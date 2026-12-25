import mongoose from 'mongoose';
import { FoodOrder } from '../models/order.model.js';
import { FoodTransaction } from '../models/foodTransaction.model.js';
import { FoodItem } from '../../admin/models/food.model.js';
import { FoodUser } from '../../../../core/users/user.model.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { getPublicApprovedRestaurantCombos } from '../../restaurant/services/publicCombos.service.js';
import { resolveStoredUploadPath } from '../../../../services/upload.service.js';
import { ValidationError, NotFoundError } from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';
import {
    assertOnlinePaymentEnabled,
    closeRazorpayQrCode,
    createRazorpayQrCode,
    fetchAllRazorpayQrPayments,
    isRazorpayConfigured
} from '../helpers/razorpay.helper.js';
import * as financeService from './finance.service.js';
import * as orderService from './order.service.js';
import { buildOrderIdentityFilter } from './order.helpers.js';

/**
 * Orders typed in by staff: phone orders (admin panel) and outside orders (restaurant app).
 *
 * The client only says WHAT was ordered (dish / variant / combo + quantity). Names, prices and
 * combo contents always come from the catalog here.
 *
 * Prepaid = UPI QR. The order is stored as an unpaid online order, so the restaurant does not see
 * it until the money is in. An unpaid order is cancelled when its QR expires.
 */

const QR_LIFETIME_SECONDS = 30 * 60;

const positive = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
};

const modePrices = (entry) => {
    const price = positive(entry?.price) ?? 0;
    return {
        codPrice: positive(entry?.codPrice) ?? price,
        prepaidPrice: positive(entry?.prepaidPrice) ?? price
    };
};

const assertRestaurantId = (restaurantId) => {
    if (!mongoose.Types.ObjectId.isValid(String(restaurantId || ''))) {
        throw new ValidationError('Please select a restaurant');
    }
    return String(restaurantId);
};

const cleanPhone = (value) => String(value || '').replace(/\D/g, '').slice(-10);

const phoneFilter = (phone) => ({ phone: { $in: [phone, `+91${phone}`, `91${phone}`] } });

/** Dishes and combos that can be ordered right now, in a small flat shape for the order form. */
export async function getManualOrderMenu(restaurantIdRaw) {
    const restaurantId = assertRestaurantId(restaurantIdRaw);
    const [foods, combos] = await Promise.all([
        FoodItem.find({ restaurantId, approvalStatus: 'approved', isAvailable: { $ne: false } })
            .select('name categoryName price prepaidPrice codPrice variants image foodType')
            .sort({ categoryName: 1, name: 1 })
            .limit(2000)
            .lean(),
        getPublicApprovedRestaurantCombos(restaurantId)
    ]);

    return {
        items: foods.map((food) => ({
            id: String(food._id),
            name: food.name,
            category: food.categoryName || 'Menu',
            isVeg: food.foodType === 'Veg',
            image: resolveStoredUploadPath(food.image || ''),
            ...modePrices(food),
            variants: (food.variants || []).map((v) => ({ id: String(v._id), name: v.name, ...modePrices(v) }))
        })),
        combos: (combos || []).map((combo) => ({
            id: String(combo.id),
            name: combo.name,
            isVeg: combo.isVeg,
            image: resolveStoredUploadPath(combo.image || ''),
            codPrice: combo.comboPrice,
            prepaidPrice: combo.comboPrice,
            originalPrice: combo.originalPrice,
            items: combo.items.map((it) => ({ name: it.name, variantName: it.variantName, quantity: it.quantity }))
        }))
    };
}

/** Turn the form's lines into full order lines. Prices are left out: the pricing service fills them in. */
async function resolveItems(restaurantId, rawItems) {
    const lines = Array.isArray(rawItems) ? rawItems : [];
    if (lines.length === 0) throw new ValidationError('Please add at least one item');
    if (lines.length > 100) throw new ValidationError('Too many items in one order');

    const foodIds = lines
        .filter((l) => !l?.isCombo)
        .map((l) => String(l?.itemId || ''))
        .filter((id) => mongoose.Types.ObjectId.isValid(id));
    const [foods, combos] = await Promise.all([
        FoodItem.find({
            _id: { $in: foodIds },
            restaurantId,
            approvalStatus: 'approved',
            isAvailable: { $ne: false }
        }).lean(),
        lines.some((l) => l?.isCombo) ? getPublicApprovedRestaurantCombos(restaurantId) : []
    ]);
    const foodById = new Map(foods.map((f) => [String(f._id), f]));
    const comboById = new Map((combos || []).map((c) => [String(c.id), c]));

    return lines.map((line) => {
        const itemId = String(line?.itemId || '');
        const quantity = Number(line?.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
            throw new ValidationError('Item quantity is not valid');
        }
        const notes = String(line?.notes || '').trim().slice(0, 300);

        if (line?.isCombo) {
            const combo = comboById.get(itemId);
            if (!combo) throw new ValidationError('A selected combo is no longer available');
            return {
                itemId,
                isCombo: true,
                comboId: itemId,
                name: combo.name,
                isVeg: combo.isVeg,
                image: combo.image,
                quantity,
                notes,
                comboItems: combo.items.map(({ foodId, name, variantName, quantity: qty, foodType }) => ({
                    foodId, name, variantName, quantity: qty, foodType
                }))
            };
        }

        const food = foodById.get(itemId);
        if (!food) throw new ValidationError('A selected dish is no longer available');
        const variants = food.variants || [];
        const variant = variants.find((v) => String(v._id) === String(line?.variantId || ''));
        if (variants.length > 0 && !variant) {
            throw new ValidationError(`Please choose a variant for ${food.name}`);
        }
        return {
            itemId,
            name: food.name,
            isVeg: food.foodType === 'Veg',
            image: food.image || '',
            quantity,
            notes,
            ...(variant
                ? { variantId: String(variant._id), variantName: variant.name, variantPrice: Number(variant.price) || 0 }
                : {})
        };
    });
}

function resolveLocation(address) {
    const coordinates = (address?.location?.coordinates || []).map(Number);
    const [lng, lat] = coordinates;
    if (coordinates.length !== 2 || !(Math.abs(lng) <= 180) || !(Math.abs(lat) <= 90)) {
        throw new ValidationError('Please pick the delivery location on the map');
    }
    return { type: 'Point', coordinates };
}

const orderPaymentMethod = (method) => (method === 'qr' ? 'razorpay' : 'cash');

/** Bill preview. */
export async function calculateManualOrder({ restaurantId: rawId, items: rawItems, address, paymentMethod }) {
    const restaurantId = assertRestaurantId(rawId);
    const items = await resolveItems(restaurantId, rawItems);
    const { pricing } = await orderService.calculateOrder(null, {
        restaurantId,
        items,
        paymentMethod: orderPaymentMethod(paymentMethod),
        deliveryAddress: { location: resolveLocation(address) }
    });
    return pricing;
}

async function findOrCreateCustomer(name, phone) {
    const user = await FoodUser.findOne(phoneFilter(phone));
    if (!user) return FoodUser.create({ name, phone, role: 'USER' });
    if (!user.name?.trim() || user.name.trim() === 'User') {
        user.name = name;
        await user.save();
    }
    return user;
}

/**
 * @param {Object} body form data
 * @param {{ restaurantId: string, placedBy: 'admin'|'restaurant', actorId?: string }} context
 */
export async function createManualOrder(body, { restaurantId: rawId, placedBy, actorId }) {
    const restaurantId = assertRestaurantId(rawId);
    const customerName = String(body?.customerName || '').trim().slice(0, 100);
    const phone = cleanPhone(body?.customerPhone);
    const street = String(body?.address?.street || '').trim();
    const isQr = body?.paymentMethod === 'qr';

    if (!customerName) throw new ValidationError('Customer name is required');
    if (!/^[6-9]\d{9}$/.test(phone)) throw new ValidationError('Please enter a valid 10-digit mobile number');
    if (!street) throw new ValidationError('Delivery address is required');
    const location = resolveLocation(body.address);
    if (isQr) {
        await assertOnlinePaymentEnabled();
        if (!isRazorpayConfigured()) throw new ValidationError('QR payment is not set up. Please use cash on delivery.');
    }

    const restaurant = await FoodRestaurant.findById(restaurantId).select('city state').lean();
    if (!restaurant) throw new ValidationError('Restaurant not found');

    const items = await resolveItems(restaurantId, body.items);
    const paymentMethod = orderPaymentMethod(body.paymentMethod);
    const { pricing } = await orderService.calculateOrder(null, {
        restaurantId, items, paymentMethod, deliveryAddress: { location }
    });
    const customer = await findOrCreateCustomer(customerName, phone);

    const tag = placedBy === 'restaurant' ? '[Outside Order]' : '[Phone Order]';
    const { order } = await orderService.createOrder(customer._id, {
        restaurantId,
        items,
        customerName,
        customerPhone: phone,
        address: {
            label: 'Home',
            fullName: customerName,
            name: customerName,
            phone,
            street,
            additionalDetails: String(body.address.additionalDetails || '').trim(),
            city: String(body.address.city || restaurant.city || 'Ranchi').trim(),
            state: String(body.address.state || restaurant.state || 'Jharkhand').trim(),
            zipCode: String(body.address.zipCode || '').trim(),
            location
        },
        pricing,
        paymentMethod,
        note: `${tag} ${String(body.note || '').trim()}`.trim(),
        placedBy
    });

    if (!isQr) return { order, qr: null };

    try {
        const qr = await createPrepaidQr(order, { role: placedBy === 'restaurant' ? 'RESTAURANT' : 'ADMIN', id: actorId });
        return { order, qr };
    } catch (err) {
        logger.error(`Prepaid QR failed for order ${order._id}: ${err?.message || err}`);
        await cancelUnpaid(order._id, { placedBy, note: 'Payment QR could not be created' });
        throw new ValidationError('Could not create the payment QR. Please try again or use cash on delivery.');
    }
}

async function createPrepaidQr(order, actor) {
    const amount = Number(order.pricing?.total) || 0;
    const closeBy = Math.floor(Date.now() / 1000) + QR_LIFETIME_SECONDS;
    const reference = String(order.order_id || order._id);
    const created = await createRazorpayQrCode({
        amountPaise: Math.round(amount * 100),
        closeBy,
        description: `Payment for order ${reference}`,
        notes: { order_id: String(order._id), order_reference: reference, purpose: 'prepaid_order' },
        // The fallback QR is a plain UPI code whose payment can never be confirmed
        allowFallback: false
    });
    if (!created?.id || !created?.image_url) throw new Error('Razorpay returned an invalid QR response');

    const qr = {
        qrId: String(created.id),
        imageUrl: String(created.image_url),
        amount,
        paymentLinkId: '',
        shortUrl: '',
        status: 'active',
        expiresAt: new Date(closeBy * 1000)
    };
    await financeService.savePrepaidQr(order._id, qr, { actor });
    return qr;
}

/** Record a captured QR payment and release the order to the restaurant. Safe to call repeatedly. */
export async function settlePrepaidQrPayment(orderId, payment, source) {
    if (String(payment?.status || '').toLowerCase() !== 'captured') return false;
    const result = await financeService.capturePayment(orderId, {
        method: 'razorpay',
        source,
        actor: { role: 'SYSTEM' },
        gatewayPaymentId: String(payment.id || ''),
        amountPaise: Number(payment.amount || 0),
        note: `Prepaid QR payment verified via ${source}`
    });
    // Whoever wins the capture (webhook, polling or the watchdog) does the follow-up, once
    if (result.applied) await orderService.afterOnlinePaymentCaptured(orderId);
    return result.applied || String(result.reason || '').startsWith('already_');
}

/** Ask Razorpay whether the QR was paid. Throws when Razorpay cannot be reached. */
export async function syncPrepaidQr(orderId) {
    const transaction = await FoodTransaction.findOne({ orderId }).select('payment').lean();
    if (transaction?.payment?.status === 'paid') return true;
    const qrId = transaction?.payment?.qr?.qrId;
    if (!qrId) return false;
    const result = await fetchAllRazorpayQrPayments(qrId);
    for (const payment of result?.items || []) {
        if (await settlePrepaidQrPayment(orderId, payment, 'qr_poll')) return true;
    }
    return false;
}

/** Cancel an order that was never paid. Returns false if it was paid or handled meanwhile. */
export async function cancelUnpaid(orderId, { placedBy = '', note = 'Payment not completed' } = {}) {
    const to = placedBy === 'restaurant'
        ? 'cancelled_by_restaurant'
        : placedBy === 'admin' ? 'cancelled_by_admin' : 'cancelled_by_user';
    // Claim first, so a payment arriving now is seen as late and refunded automatically
    const claimed = await FoodOrder.findOneAndUpdate(
        { _id: orderId, orderStatus: 'created', 'payment.status': 'created', 'payment.method': 'razorpay' },
        {
            $set: { orderStatus: to },
            $push: { statusHistory: { at: new Date(), byRole: 'SYSTEM', from: 'created', to, note } }
        }
    ).lean();
    if (!claimed) return false;
    await financeService.expireUnpaidOnlineOrder(orderId, { reason: note });
    if (claimed.payment?.qr?.qrId) {
        await closeRazorpayQrCode(claimed.payment.qr.qrId).catch((err) => {
            logger.warn(`Could not close QR ${claimed.payment.qr.qrId}: ${err?.message || err}`);
        });
    }
    return true;
}

async function findManualOrder(orderId, restaurantId) {
    const identity = buildOrderIdentityFilter(orderId);
    if (!identity) throw new ValidationError('Order id required');
    const order = await FoodOrder.findOne({
        ...identity,
        placedBy: restaurantId ? 'restaurant' : 'admin',
        ...(restaurantId ? { restaurantId: new mongoose.Types.ObjectId(String(restaurantId)) } : {})
    }).select('orderStatus payment pricing.total placedBy').lean();
    if (!order) throw new NotFoundError('Order not found');
    return order;
}

/** Polled by the QR screen. Pass restaurantId to limit access to that restaurant's own orders. */
export async function getManualOrderPaymentStatus(orderId, { restaurantId } = {}) {
    let order = await findManualOrder(orderId, restaurantId);
    if (order.payment?.status === 'created' && order.payment?.qr?.qrId) {
        try {
            if (await syncPrepaidQr(order._id)) order = await findManualOrder(orderId, restaurantId);
        } catch (err) {
            logger.warn(`QR status check failed for order ${order._id}: ${err?.message || err}`);
        }
    }
    const cancelled = String(order.orderStatus).includes('cancel');
    const expired = order.payment?.qr?.expiresAt && new Date(order.payment.qr.expiresAt) <= new Date();
    return {
        status: cancelled ? 'cancelled' : order.payment?.status === 'paid' ? 'paid' : expired ? 'expired' : 'pending',
        amount: order.pricing?.total || 0
    };
}

/** Staff closed the QR without a payment. Checks Razorpay first so a paid order is never cancelled. */
export async function cancelManualOrderPayment(orderId, { restaurantId } = {}) {
    const order = await findManualOrder(orderId, restaurantId);
    if (order.payment?.status === 'created' && order.payment?.qr?.qrId) {
        try {
            await syncPrepaidQr(order._id);
        } catch (err) {
            logger.warn(`QR check before cancel failed for order ${order._id}: ${err?.message || err}`);
            throw new ValidationError('Could not check the payment. Please try again in a moment.');
        }
        await cancelUnpaid(order._id, { placedBy: order.placedBy, note: 'QR payment cancelled by staff' });
    }
    return getManualOrderPaymentStatus(orderId, { restaurantId });
}

/**
 * Prefill for a known mobile number. A restaurant only gets customers and addresses from its own
 * past orders, so the form cannot be used to look up other people's details.
 */
export async function lookupManualOrderCustomer(phoneRaw, { restaurantId }) {
    const phone = cleanPhone(phoneRaw);
    if (phone.length !== 10) return { exists: false };
    const user = await FoodUser.findOne(phoneFilter(phone)).select('name').lean();
    if (!user) return { exists: false };

    const orders = await FoodOrder.find({
        userId: user._id,
        restaurantId: new mongoose.Types.ObjectId(String(restaurantId))
    }).sort({ createdAt: -1 }).limit(10).select('deliveryAddress customerName').lean();
    if (orders.length === 0) return { exists: false };

    const seen = new Set();
    const recentAddresses = orders
        .map((o) => o.deliveryAddress)
        .filter((a) => {
            const key = `${a?.street}|${a?.additionalDetails || ''}`;
            if (!a?.street || a?.location?.coordinates?.length !== 2 || seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, 3);
    return { exists: true, customer: { name: orders[0].customerName || user.name || '', phone, recentAddresses } };
}
