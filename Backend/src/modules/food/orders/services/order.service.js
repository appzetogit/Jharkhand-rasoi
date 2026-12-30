import mongoose from 'mongoose';
import { FoodOrder, FoodSettings } from '../models/order.model.js';
// import { paymentSnapshotFromOrder } from './foodOrderPayment.service.js';
import { logger } from '../../../../utils/logger.js';
import { FoodUser } from '../../../../core/users/user.model.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { FoodDeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { FoodZone } from '../../admin/models/zone.model.js';
import { FoodFeeSettings } from '../../admin/models/feeSettings.model.js';
import { FoodBusinessSettings } from '../../admin/models/businessSettings.model.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../../../../core/auth/errors.js';
import { buildPaginationOptions, buildPaginatedResult, parseQueryLimit, parseQueryPage } from '../../../../utils/helpers.js';
import { FoodOffer } from '../../admin/models/offer.model.js';
import { FoodOfferUsage } from '../../admin/models/offerUsage.model.js';
import { FoodDeliveryCommissionRule } from '../../admin/models/deliveryCommissionRule.model.js';
import { FoodRestaurantCommission } from '../../admin/models/restaurantCommission.model.js';
import { FoodTransaction } from '../models/foodTransaction.model.js';
import { FoodSupportTicket } from '../../user/models/supportTicket.model.js';
import { config } from '../../../../config/env.js';
import {
    createRazorpayOrder,
    verifyPaymentSignature,
    getRazorpayKeyId,
    isRazorpayConfigured,
    initiateRazorpayRefund
} from '../helpers/razorpay.helper.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { addOrderJob } from '../../../../queues/producers/order.producer.js';
import { fetchPolyline } from '../utils/googleMaps.js';
import { getDrivingDistances } from '../../../../services/googleMaps.service.js';
import { getFirebaseDB } from '../../../../config/firebase.js';
import * as foodTransactionService from './foodTransaction.service.js';
import * as userWalletService from '../../user/services/userWallet.service.js';
import { resolveReferralForOrder, useReferralForOrder } from '../../user/services/referralUsage.service.js';
import * as financeService from './finance.service.js';
import { withTransaction, sessionOpts } from '../../../../utils/dbTransaction.js';
import { round2 } from '../../../../utils/money.js';
import { calculateOrderPricing } from './order-pricing.service.js';
import { applyPaymentModePrices } from './order-item-price.service.js';
import * as dispatchService from './order-dispatch.service.js';
import { clearDeliveryOffersForOrder } from './order-dispatch.firebase.js';
import * as deliveryService from './order-delivery.service.js';
import { dismissOfferOnCancel, getOfferSecondsLeft, isFranchiseOfferPending, releaseFranchiseOffer } from './franchiseOffer.service.js';
import { getDeliveryPartnerOrderCapacity } from '../../delivery/services/deliveryMultiOrderSettings.service.js';
import * as paymentService from './order-payment.service.js';
import { isFranchiseOwnDeliveryActive } from '../../restaurant/services/dedicatedDelivery.service.js';
import {
  enqueueOrderEvent,
  haversineKm,
  generateFourDigitDeliveryOtp,
  sanitizeOrderForExternal,
  emitDeliveryDropOtpToUser,
  notifyOwnersSafely,
  notifyOwnerSafely,
  buildOrderIdentityFilter,
  toGeoPoint,
  pushStatusHistory,
  normalizeOrderForClient,
  applyAggregateRating,
  buildDeliverySocketPayload,
  notifyRestaurantNewOrder,
  isStatusAdvance,
} from './order.helpers.js';




const COMMISSION_CACHE_MS = 10 * 1000;
let commissionRulesCache = null;
let commissionRulesLoadedAt = 0;

async function getActiveCommissionRules() {
  const now = Date.now();
  if (
    commissionRulesCache &&
    now - commissionRulesLoadedAt < COMMISSION_CACHE_MS
  ) {
    return commissionRulesCache;
  }
  const list = await FoodDeliveryCommissionRule.find({
    status: { $ne: false },
  }).lean();
  commissionRulesCache = list || [];
  commissionRulesLoadedAt = now;
  return commissionRulesCache;
}

// 🗑️ Moved to foodTransaction.service.js to centralize finance logic.


async function getRiderEarning(distanceKm, deliveryFee = 0) {
  const d = Number(distanceKm);
  const rules = await getActiveCommissionRules();

  if (rules && rules.length > 0) {
    const sorted = [...rules].sort(
      (a, b) => (a.minDistance || 0) - (b.minDistance || 0),
    );
    const baseRule = sorted.find((r) => Number(r.minDistance || 0) === 0) || null;
    if (baseRule) {
      let earning = Number(baseRule.basePayout || 0);
      const validDist = Number.isFinite(d) && d > 0 ? d : 0;
      for (const r of sorted) {
        const perKm = Number(r.commissionPerKm || 0);
        if (!Number.isFinite(perKm) || perKm <= 0) continue;
        const min = Number(r.minDistance || 0);
        const max = r.maxDistance == null ? null : Number(r.maxDistance);
        if (validDist <= min) continue;
        const upper = max == null ? validDist : Math.min(validDist, max);
        const kmInSlab = Math.max(0, upper - min);
        if (kmInSlab > 0) {
          earning += kmInSlab * perKm;
        }
      }
      if (Number.isFinite(earning) && earning > 0) return Math.round(earning);
    }
  }

  // Fallback if no commission rules are configured in Admin yet:
  // 1. Pass the customer's delivery fee to the rider if charged (e.g. ₹30, ₹40, ₹50)
  const fee = Number(deliveryFee);
  if (Number.isFinite(fee) && fee > 0) {
    return Math.round(fee);
  }

  // 2. Standard baseline payout (Base ₹30 + ₹5/km)
  const validDist = Number.isFinite(d) && d > 0 ? d : 1;
  const fallbackEarning = 30 + Math.max(0, validDist - 1) * 5;
  return Math.round(fallbackEarning);
}

/** Append-only food_order_payments row; never blocks main flow on failure */
// 🗑️ Deprecated in favor of FoodTransaction system.

// ----- Settings -----
export async function getDispatchSettings() {
  return dispatchService.getDispatchSettings();
}

export async function updateDispatchSettings(dispatchMode, adminId) {
  return dispatchService.updateDispatchSettings(dispatchMode, adminId);
}

// ----- Calculate (validation + return pricing from payload) -----
export async function calculateOrder(userId, dto) {
  return calculateOrderPricing(userId, dto);
}

/**
 * Ring the restaurant about a new order. An outside order was typed in by the restaurant itself,
 * so it is accepted straight away instead (which also starts the rider search).
 */
async function announceOrderToRestaurant(order) {
  if (order.placedBy !== "restaurant") {
    void notifyRestaurantNewOrder(order);
    return;
  }
  try {
    await updateOrderStatusRestaurant(
      String(order._id),
      String(order.restaurantId),
      "preparing",
      "Outside order added by the restaurant",
    );
  } catch (err) {
    logger.error(`Auto-accept failed for outside order ${order._id}: ${err?.message || err}`);
    void notifyRestaurantNewOrder(order);
  }
}

// ----- Create order -----
export async function createOrder(userId, dto) {
  const restaurant = await FoodRestaurant.findById(dto.restaurantId)
    .select("status restaurantName zoneId location city isAcceptingOrders")
    .lean();
  if (!restaurant) throw new ValidationError("Restaurant not found");

  const businessSettings = await FoodBusinessSettings.findOne().select('maintenanceMode onlinePaymentEnabled').lean();
  if (businessSettings?.onlinePaymentEnabled === false && (dto.paymentMethod === "razorpay" || dto.paymentMethod === "card")) {
    throw new ValidationError('Online payment is currently unavailable. Please choose another payment method.');
  }
  if (businessSettings?.maintenanceMode) {
    let isIndore = false;
    if (restaurant.zoneId) {
      const zone = await FoodZone.findById(restaurant.zoneId).select('name').lean();
      if (zone && zone.name && zone.name.toLowerCase() === 'indore') {
        isIndore = true;
      }
    }
    if (!isIndore) {
      throw new ValidationError('Ordering is temporarily unavailable due to maintenance. Please try again later.');
    }
  }

  if (restaurant.status !== "approved")
    throw new ValidationError("Restaurant not accepting orders");
  if (restaurant.isAcceptingOrders === false)
    throw new ValidationError("Restaurant not accepting orders");

  // Franchise with own delivery ON: its own riders deliver, so platform rider availability does not matter.
  const isFranchiseOwnDelivery = await isFranchiseOwnDeliveryActive(dto.restaurantId);

  // Check if delivery partners are available online in the zone (for immediate orders)
  if (!dto.scheduledAt && !isFranchiseOwnDelivery) {
    const riderAvailability = await dispatchService.checkRidersAvailabilityInZone({
      restaurantId: dto.restaurantId,
      zoneId: dto.zoneId || restaurant.zoneId,
    });
    if (!riderAvailability.available) {
      if (process.env.NODE_ENV === 'production' && !process.env.ALLOW_ORDER_WITHOUT_RIDERS) {
        const err = new ValidationError('All riders are busy, kindly try after some time');
        err.code = 'NO_RIDERS_AVAILABLE';
        throw err;
      } else {
        console.warn('[createOrder] No online riders available, but allowing order creation in non-production mode.');
      }
    }
  }

  const settings = await getDispatchSettings();
  const dispatchMode = settings.dispatchMode;

  const deliveryAddress = {
    label: dto.address?.label || "Home",
    name: dto.address?.name || dto.address?.fullName || dto.customerName || "",
    fullName: dto.address?.fullName || dto.address?.name || dto.customerName || "",
    street: dto.address?.street || dto.address?.formattedAddress || dto.address?.address || "Selected Location",
    additionalDetails: dto.address?.additionalDetails || "",
    city: dto.address?.city || "Indore",
    state: dto.address?.state || "Madhya Pradesh",
    zipCode: dto.address?.zipCode || "",
    phone: dto.address?.phone || "",
    location: dto.address?.location?.coordinates
      ? { type: "Point", coordinates: dto.address.location.coordinates }
      : (Number.isFinite(Number(dto.address?.longitude)) && Number.isFinite(Number(dto.address?.latitude)))
        ? { type: "Point", coordinates: [Number(dto.address.longitude), Number(dto.address.latitude)] }
        : undefined,
  };

  const paymentMethod =
    dto.paymentMethod === "card" ? "razorpay" : dto.paymentMethod;
  const isCash = paymentMethod === "cash";
  const isWallet = paymentMethod === "wallet";

  if (isCash) {
    const customer = await FoodUser.findById(userId).select("codEnabled").lean();
    if (customer && customer.codEnabled === false) {
      throw new ValidationError("Cash on Delivery is not available for your account. Please choose another payment method.");
    }
  }

  // COD orders are charged the restaurant's COD price, online orders the prepaid price.
  const modePricedItems = await applyPaymentModePrices(dto.items || [], {
    restaurantId: dto.restaurantId,
    paymentMethod: dto.payment?.method || paymentMethod,
  });
  const resolvedItems = modePricedItems.map((item) => {
    const price = Number(item?.price);
    const addons = Array.isArray(item?.addons)
      ? item.addons.map(a => ({ name: String(a?.name || '').trim(), price: Math.max(0, Number(a?.price || 0)) })).filter(a => Boolean(a.name))
      : [];
    const comboItems = Array.isArray(item?.comboItems)
      ? item.comboItems
          .map((ci) => ({
            foodId: String(ci?.foodId || ''),
            name: String(ci?.name || '').trim(),
            variantName: String(ci?.variantName || '').trim(),
            quantity: Math.max(1, Math.floor(Number(ci?.quantity) || 1)),
            foodType: String(ci?.foodType || '').trim()
          }))
          .filter((ci) => Boolean(ci.name))
      : [];
    const isCombo = Boolean(item?.isCombo || item?.comboId);
    return {
      ...item,
      price,
      addons,
      isCombo,
      comboId: item?.comboId ? String(item.comboId) : (isCombo ? String(item?.itemId || '') : ''),
      comboItems
    };
  });

// Ensure pricing is present and consistent.
  const computedSubtotal = resolvedItems.reduce((sum, item) => {
    const price = Number(item?.price);
    const qty = Number(item?.quantity);
    if (!Number.isFinite(price) || !Number.isFinite(qty)) return sum;
    return sum + Math.max(0, price) * Math.max(0, qty);
  }, 0);
  const normalizedPricing = {
    subtotal: Number(dto.pricing?.subtotal ?? computedSubtotal),
    tax: Number(dto.pricing?.tax ?? 0),
    packagingFee: Number(dto.pricing?.packagingFee ?? 0),
    deliveryFee: Number(dto.pricing?.deliveryFee ?? 0),
    platformFee: Number(dto.pricing?.platformFee ?? 0),
    deliveryTip: Math.max(0, Number(dto.pricing?.deliveryTip ?? dto.deliveryTip ?? 0)),
    discount: Number(dto.pricing?.discount ?? 0),
    total: Number(dto.pricing?.total ?? 0),
    currency: String(dto.pricing?.currency || "INR"),
  };
  const computedTotal = Math.max(
    0,
    (Number.isFinite(normalizedPricing.subtotal)
      ? normalizedPricing.subtotal
      : 0) +
      (Number.isFinite(normalizedPricing.tax) ? normalizedPricing.tax : 0) +
      (Number.isFinite(normalizedPricing.packagingFee)
        ? normalizedPricing.packagingFee
        : 0) +
      (Number.isFinite(normalizedPricing.deliveryFee)
        ? normalizedPricing.deliveryFee
        : 0) +
      (Number.isFinite(normalizedPricing.platformFee) ? normalizedPricing.platformFee : 0) +
      (Number.isFinite(normalizedPricing.deliveryTip) ? normalizedPricing.deliveryTip : 0) -
      (Number.isFinite(normalizedPricing.discount)
        ? normalizedPricing.discount
        : 0),
  );
  if (
    !Number.isFinite(normalizedPricing.total) ||
    normalizedPricing.total <= 0
  ) {
    normalizedPricing.total = computedTotal;
  }

  // The cart may send a subtotal priced for the other payment mode (e.g. user switched
  // COD <-> online just before placing). Item prices above are authoritative for the
  // chosen mode, so move the subtotal and total by the difference.
  if (Number.isFinite(normalizedPricing.subtotal) && Math.abs(normalizedPricing.subtotal - computedSubtotal) >= 0.5) {
    const diff = computedSubtotal - normalizedPricing.subtotal;
    logger.warn(`Order pricing: subtotal adjusted for payment mode ${paymentMethod} by ${diff.toFixed(2)}`);
    normalizedPricing.subtotal = computedSubtotal;
    normalizedPricing.total = Math.max(0, normalizedPricing.total + diff);
  }

  // Referral money comes off the amount to pay. The limit is a share of the order total, so that
  // total is worked out here from its parts instead of trusting the one the app sent.
  const requestedReferral = Number(dto.pricing?.referralUsed) || 0;
  if (requestedReferral > 0) {
    const orderTotal = Math.max(
      0,
      round2(
        normalizedPricing.subtotal + normalizedPricing.tax + normalizedPricing.packagingFee +
          normalizedPricing.deliveryFee + normalizedPricing.platformFee + normalizedPricing.deliveryTip -
          normalizedPricing.discount,
      ),
    );
    normalizedPricing.referralUsed = await resolveReferralForOrder(userId, orderTotal, requestedReferral);
    normalizedPricing.total = round2(orderTotal - normalizedPricing.referralUsed);
  }

  const payment = {
    method: paymentMethod,
    status: isCash ? "cod_pending" : isWallet ? "paid" : "created",
    amountDue: normalizedPricing.total ?? 0,
    razorpay: {},
    qr: {},
  };

  let distanceKm = null;
  const rCoords = restaurant.location?.coordinates;
  const dCoords = deliveryAddress.location?.coordinates || dto.address?.location?.coordinates;
  if (
    rCoords?.length === 2 &&
    dCoords?.length === 2
  ) {
    const [rLng, rLat] = rCoords;
    const [dLng, dLat] = dCoords;
    try {
      const origin = { lat: rLat, lng: rLng };
      const dests = [{ id: "delivery", lat: dLat, lng: dLng }];
      const distances = await getDrivingDistances(origin, dests);
      const distInfo = distances.get("delivery");
      
      if (distInfo && distInfo.distanceValue) {
        distanceKm = distInfo.distanceValue / 1000;
      } else {
        const d = haversineKm(rLat, rLng, dLat, dLng);
        distanceKm = Number.isFinite(d) ? d : null;
      }
    } catch (err) {
      const d = haversineKm(rLat, rLng, dLat, dLng);
      distanceKm = Number.isFinite(d) ? d : null;
    }
  } else {
    console.warn(
      `Food order: distance not available, rider earning set to 0`,
    );
  }

  // ENFORCE MAXIMUM FOOD DELIVERY DISTANCE
  const MAX_DELIVERY_DISTANCE_KM = 35;
  if (distanceKm !== null && distanceKm > MAX_DELIVERY_DISTANCE_KM) {
    throw new ValidationError(
      `The selected delivery address is outside this restaurant's delivery zone (${distanceKm.toFixed(1)} km away). Maximum delivery range is ${MAX_DELIVERY_DISTANCE_KM} km.`
    );
  }

  // Cross-city validation if distance was not computable via coordinates
  if (
    restaurant.city &&
    deliveryAddress.city &&
    restaurant.city.trim().toLowerCase() !== deliveryAddress.city.trim().toLowerCase()
  ) {
    if (distanceKm === null || distanceKm > MAX_DELIVERY_DISTANCE_KM) {
      throw new ValidationError(
        `The selected delivery address in ${deliveryAddress.city} is outside this restaurant's service area (${restaurant.city}). Please select an address in ${restaurant.city}.`
      );
    }
  }

  // Franchise's own riders are paid salary by the franchise: no per-order pay or bonus from admin (tip only).
  let riderEarning = isFranchiseOwnDelivery
    ? 0
    : await getRiderEarning(distanceKm, normalizedPricing.deliveryFee);

  // Apply delivery bonus from fee settings
  const feeSettings = await FoodFeeSettings.findOne({ isActive: true }).lean();
  const deliveryBonusAmount = isFranchiseOwnDelivery ? 0 : Number(feeSettings?.deliveryBonusAmount || 0);
  if (deliveryBonusAmount > 0) {
    riderEarning += deliveryBonusAmount;
  }
  if (normalizedPricing.deliveryTip > 0) {
    riderEarning += normalizedPricing.deliveryTip;
  }
  
  // Calculate restaurant commission and taxes from subtotal
  const commissionSnapshot = await foodTransactionService.getRestaurantCommissionSnapshot({
    pricing: normalizedPricing,
    restaurantId: dto.restaurantId
  });

  normalizedPricing.restaurantCommission = commissionSnapshot.commissionAmount || 0;
  normalizedPricing.gstOnItem = commissionSnapshot.gstOnItem || 0;
  normalizedPricing.gstOnCommission = commissionSnapshot.gstOnCommission || 0;
  normalizedPricing.paymentGatewayFee = commissionSnapshot.paymentGatewayFee || 0;
  normalizedPricing.tcs = commissionSnapshot.tcs || 0;

  // Franchise own-delivery: the franchise pays its riders, so it keeps the delivery fee
  // (base fee, not its GST) minus admin's delivery commission. Platform orders: admin keeps the fee.
  const safeDeliveryFee = Number.isFinite(normalizedPricing.deliveryFee) ? normalizedPricing.deliveryFee : 0;
  normalizedPricing.deliveryFeeTo = isFranchiseOwnDelivery ? "franchise" : "platform";
  normalizedPricing.franchiseDeliveryCommission = isFranchiseOwnDelivery
    ? await foodTransactionService.getFranchiseDeliveryCommission(dto.restaurantId, safeDeliveryFee)
    : 0;
  const platformDeliveryFee = isFranchiseOwnDelivery
    ? normalizedPricing.franchiseDeliveryCommission
    : safeDeliveryFee;

  const platformProfit = Math.max(
    0,
    platformDeliveryFee +
      (Number.isFinite(normalizedPricing.platformFee) ? normalizedPricing.platformFee : 0) +
      normalizedPricing.restaurantCommission + 
      normalizedPricing.gstOnItem +
      normalizedPricing.paymentGatewayFee + 
      normalizedPricing.tcs -
      riderEarning,
  );

  const customerUser = await FoodUser.findById(userId)
    .select("name phone isSubscribed subscriptionPlanId subscriptionPlanName subscriptionBadge subscriptionPriority subscriptionExpiresAt")
    .lean();

  const isSubscribed = Boolean(
    customerUser?.isSubscribed &&
    customerUser?.subscriptionExpiresAt &&
    new Date(customerUser.subscriptionExpiresAt) > new Date()
  );

  const order = new FoodOrder({
    isPriority: isSubscribed,
    priorityLevel: isSubscribed ? (customerUser?.subscriptionPriority || 1) : 0,
    customerSubscription: isSubscribed ? {
      isSubscribed: true,
      planId: customerUser?.subscriptionPlanId || null,
      planName: customerUser?.subscriptionPlanName || 'VIP Member',
      badgeText: customerUser?.subscriptionBadge || '⭐ VIP',
      priorityLevel: customerUser?.subscriptionPriority || 1
    } : null,
    userId: new mongoose.Types.ObjectId(userId),
    restaurantId: new mongoose.Types.ObjectId(dto.restaurantId),
    zoneId: dto.zoneId
      ? new mongoose.Types.ObjectId(dto.zoneId)
      : restaurant.zoneId,
    items: resolvedItems,
    deliveryAddress,
    customerName: dto.customerName || deliveryAddress.fullName || "",
    customerPhone: dto.customerPhone || deliveryAddress.phone || "",
    pricing: normalizedPricing,
    payment,
    orderStatus: "created",
    dispatch: {
      modeAtCreation: dispatchMode,
      mode: isFranchiseOwnDelivery ? "franchise_own" : "platform",
      status: "unassigned",
    },
    statusHistory: [
      {
        at: new Date(),
        byRole: "SYSTEM",
        from: "",
        to: "created",
        note: "Order placed",
      },
    ],
    note: dto.note || "",
    placedBy: dto.placedBy || "customer",
    restaurantNote: dto.restaurantNote || "",
    sendCutlery: dto.sendCutlery !== false,
    deliveryFleet: dto.deliveryFleet || "standard",
    scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
    riderEarning,
    deliveryBonusAmount,
    deliveryDistanceKm: Number.isFinite(distanceKm) ? Math.round(distanceKm * 100) / 100 : null,
    platformProfit,
  });

  let razorpayPayload = null;

  if (paymentMethod === "razorpay" && isRazorpayConfigured()) {
    const amountPaise = Math.round((normalizedPricing.total ?? 0) * 100);
    if (amountPaise < 100)
      throw new ValidationError("Amount too low for online payment");
    try {
      const rzOrder = await createRazorpayOrder(amountPaise, "INR", order._id.toString());
      razorpayPayload = {
        key: getRazorpayKeyId(),
        orderId: rzOrder.id,
        amount: rzOrder.amount,
        currency: rzOrder.currency || "INR",
      };
      // Store Razorpay order id in local payment snapshot (ledger will store it)
      payment.razorpay = { orderId: rzOrder.id, paymentId: "", signature: "" };
      payment.status = "created";
    } catch (err) {
      throw new ValidationError(err?.message || "Payment gateway error");
    }
  }

  // Order, wallet debit and finance record are written in ONE database transaction:
  // either all three exist or none do (no orphan orders, no money taken without an order).
  await withTransaction(async (session) => {
    try {
      await order.save(sessionOpts(session));

      if (normalizedPricing.referralUsed > 0) {
        await useReferralForOrder(userId, order._id, normalizedPricing.referralUsed, order.order_id || order._id, { session });
      }

      if (isWallet) {
        await userWalletService.deductWalletBalance(
          userId,
          order.pricing.total,
          `Payment for order #${order.order_id || order._id}`,
          { orderId: order._id },
          { session },
        );
      }

      await foodTransactionService.createInitialTransaction(
        {
          ...(order.toObject?.() || order),
          pricing: normalizedPricing,
          payment,
        },
        { session },
      );
    } catch (err) {
      // Deployments without transactions (local dev): undo the order by hand
      if (!session) await FoodOrder.deleteOne({ _id: order._id }).catch(() => {});
      throw err;
    }
  });

  if (paymentMethod === "razorpay" && payment?.razorpay?.orderId) {
    // Audit can still happen here or via FinanceService events
  }

  // Realtime + push notifications.
  try {
    // Notify customer. For online payments, order is created but awaits payment confirmation.
    const isAwaitingOnlinePayment =
      String(paymentMethod || "").toLowerCase() === "razorpay" &&
      String(payment?.status || "").toLowerCase() !== "paid";
    void notifyOwnersSafely([{ ownerType: "USER", ownerId: userId }], {
      title: isAwaitingOnlinePayment
        ? "Complete Payment to Confirm Order"
        : "Order Confirmed! 🍔",
      body: isAwaitingOnlinePayment
        ? `Order #${order.order_id || order._id} is created. Please complete payment to send it to ${restaurant.restaurantName || "the restaurant"}.`
        : `Your order #${order.order_id || order._id} from ${restaurant.restaurantName || "the restaurant"} has been placed successfully.`,
      image: "https://i.ibb.co/3m2Yh7r/Tuggo-Brand-Image.png",
      data: {
        type: isAwaitingOnlinePayment
          ? "order_created_pending_payment"
          : "order_created",
        orderId: String(order._id),
        orderMongoId: order._id?.toString?.() || "",
        link: `/food/user/orders/${order._id?.toString?.() || ""}`,
      },
    });

    // Restaurant gets new-order request only when payment is already settled.
    // For Razorpay (online) payments, we skip here because verifyPayment() will
    // call notifyRestaurantNewOrder() AFTER payment is confirmed — preventing a
    // duplicate FCM push to the restaurant for the same order.
    if (!isAwaitingOnlinePayment) {
      await announceOrderToRestaurant(order);
    }
  } catch {
    // Don't block order placement on socket failures.
  }
  const couponCode = dto.pricing?.couponCode
    ? String(dto.pricing.couponCode).trim().toUpperCase()
    : "";
  if (couponCode) {
    const offer = await FoodOffer.findOne({ couponCode }).lean();
    if (offer) {
      await FoodOffer.updateOne({ _id: offer._id }, { $inc: { usedCount: 1 } });
      if (userId) {
        await FoodOfferUsage.updateOne(
          { offerId: offer._id, userId: new mongoose.Types.ObjectId(userId) },
          { $inc: { count: 1 }, $set: { lastUsedAt: new Date() } },
          { upsert: true },
        );
      }
    } else {
      const { default: Promocode } = await import('../../../../models/Promocode.js');
      await Promocode.updateOne(
        { code: couponCode, restaurantId: dto.restaurantId },
        { $inc: { usageCount: 1 } }
      );
    }
  }

  const dispatchableStatuses = [
    "ready_for_pickup",
    "ready",
  ];
  if (
    dispatchMode === "auto" &&
    (isCash ||
      order.payment.status === "paid" ||
      order.payment.status === "cod_pending") &&
    dispatchableStatuses.includes(order.orderStatus)
  ) {
    try {
      await tryAutoAssign(order._id);
    } catch {
      // leave unassigned
    }
  }

  const saved = normalizeOrderForClient(order);
  return { order: saved, razorpay: razorpayPayload };
}


/** Customer-facing sentence describing what happened to their money on cancellation. */
function describeRefund(settlement) {
  const refund = settlement?.refund;
  if (settlement?.action !== 'refund' || !refund) return '';
  if (refund.status === 'processed') {
    return refund.destination === 'wallet'
      ? ` Your refund of ₹${refund.amount} has been credited to your wallet.`
      : ` Your refund of ₹${refund.amount} has been sent back to your original payment method and will reflect in 5-7 working days.`;
  }
  if (refund.status === 'pending' || refund.status === 'initiated') {
    return ` Your refund of ₹${refund.amount} is being processed.`;
  }
  if (refund.status === 'failed') {
    return ' Your refund could not be completed automatically and has been flagged for our team to resolve.';
  }
  return '';
}

// ----- Verify payment -----
export async function verifyPayment(userId, dto) {
  const identity = buildOrderIdentityFilter(dto.orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  if (order.payment.status === "paid")
    return { order: normalizeOrderForClient(order), payment: order.payment };

  const valid = verifyPaymentSignature(
    dto.razorpayOrderId,
    dto.razorpayPaymentId,
    dto.razorpaySignature,
  );
  if (!valid) throw new ValidationError("Payment verification failed");

  // Finance service captures the payment (transaction + order snapshot, atomically, once).
  const capture = await financeService.capturePayment(order._id, {
    method: "razorpay",
    source: "verify_api",
    actor: { role: "USER", id: userId },
    gatewayPaymentId: dto.razorpayPaymentId,
    gatewayOrderId: dto.razorpayOrderId,
    signature: dto.razorpaySignature,
  });
  if (!capture.applied && !String(capture.reason || "").startsWith("already_")) {
    throw new ValidationError("Payment could not be applied to this order");
  }

  const fresh = await FoodOrder.findById(order._id);
  if (capture.applied) {
    pushStatusHistory(fresh, {
      byRole: "USER",
      byId: userId,
      from: fresh.orderStatus,
      to: "created",
      note: "Payment verified",
    });
    await fresh.save();
    await afterOnlinePaymentCaptured(fresh);
  }

  return { order: normalizeOrderForClient(fresh), payment: fresh.payment };
}

/**
 * Runs exactly once per order, by whichever path wins the capture (verify API or webhook):
 * tells the restaurant, thanks the customer, and starts dispatch.
 */
export async function afterOnlinePaymentCaptured(orderInput) {
  const order = orderInput?.payment ? orderInput : await FoodOrder.findById(orderInput);
  if (!order) return;

  // The customer paid after the order was already cancelled -> give the money straight back
  if (String(order.orderStatus || '').includes('cancel') || order.orderStatus === 'dead') {
    try {
      await financeService.settleCancellation(order._id, {
        reason: 'Payment received after the order was cancelled',
        actor: { role: 'SYSTEM' },
        refundDestination: 'source',
        source: 'late_capture',
      });
    } catch (err) {
      logger.error(`Late-capture refund failed for order ${order._id}: ${err?.message || err}`);
    }
    return;
  }

  await announceOrderToRestaurant(order);

  await notifyOwnersSafely([{ ownerType: "USER", ownerId: order.userId }], {
    title: "Payment Successful! ✅",
    body: `We have received your payment of ₹${order.payment.amountDue} for Order #${order._id.toString()}.`,
    image: "https://i.ibb.co/3m2Yh7r/Tuggo-Brand-Image.png",
    data: {
      type: "payment_success",
      orderId: String(order._id.toString()),
      orderMongoId: String(order._id),
    },
  });

  const settings = await getDispatchSettings();
  const dispatchableStatuses = [
    "ready_for_pickup",
    "ready",
  ];
  if (settings.dispatchMode === "auto" && dispatchableStatuses.includes(order.orderStatus)) {
    try {
      await tryAutoAssign(order._id);
    } catch {}
  }
}

// ----- Auto-assign -----

/**
 * Start or continue a smart cascading dispatch.
 * @param {string} orderId - Mongo ID of the order.
 * @param {object} options - Options (retry count, etc)
 */
export async function tryAutoAssign(orderId, options = {}) {
    return dispatchService.tryAutoAssign(orderId, options);
}

/**
 * Triggered by worker after 60 seconds of zero response.
 */
export async function processDispatchTimeout(orderId, partnerId, options = {}) {
    return dispatchService.processDispatchTimeout(orderId, partnerId, options);
}

// ----- User: list, get, cancel -----
/** Customer view: a franchise rider who has not accepted yet is not their rider. */
const hidePendingRider = (order) =>
  isFranchiseOfferPending(order)
    ? { ...order, dispatch: { ...order.dispatch, status: "unassigned", deliveryPartnerId: null } }
    : order;

export async function listOrdersUser(userId, query) {
  const { page, limit, skip } = buildPaginationOptions(query);
  const filter = {
    userId: new mongoose.Types.ObjectId(userId),
    // Exclude unpaid Razorpay orders (payment failed / user closed gateway)
    $nor: [
      { "payment.method": "razorpay", "payment.status": "created" }
    ]
  };
  const [docs, total] = await Promise.all([
    FoodOrder.find(filter)
      .populate(
        "restaurantId",
        "restaurantName profileImage area city location rating totalRatings",
      )
      .populate("dispatch.deliveryPartnerId", "name phone rating totalRatings")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    FoodOrder.countDocuments(filter),
  ]);
  return buildPaginatedResult({
    docs: docs.map((doc) => normalizeOrderForClient(hidePendingRider(doc))),
    total,
    page,
    limit,
  });
}

export async function getOrderById(
  orderId,
  { userId, restaurantId, deliveryPartnerId, admin } = {},
) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");
  const order = await FoodOrder.findOne(identity)
    .populate(
      "restaurantId",
      "restaurantName ownerPhone profileImage area city location rating totalRatings primaryContactNumber",
    )
    .populate("dispatch.deliveryPartnerId", "name fullName phone phoneNumber rating totalRatings profilePhoto profileImage avatar vehicle vehicleNumber vehicleType")
    .populate("userId", "name fullName phone email flag codEnabled")
    .select("+deliveryOtp +pickupOtp")
    .lean();
  if (!order) throw new NotFoundError("Order not found");

  if (admin) {
    const customerId = order.userId?._id;
    const customerOrderCount = customerId
      ? await FoodOrder.countDocuments({ userId: customerId })
      : 0;
    return normalizeOrderForClient({
      ...order,
      customerFlag: order.userId?.flag === 'red' ? 'red' : 'green',
      customerOrderCount,
    });
  }

  const orderUserId = order.userId?._id?.toString() || order.userId?.toString();
  const orderRestaurantId = order.restaurantId?._id?.toString() || order.restaurantId?.toString();
  const orderPartnerId = order.dispatch?.deliveryPartnerId?._id?.toString() || order.dispatch?.deliveryPartnerId?.toString();

  if (userId && orderUserId !== userId.toString())
    throw new ForbiddenError("Not your order");
  if (restaurantId && orderRestaurantId !== restaurantId.toString())
    throw new ForbiddenError("Not your restaurant order");
  if (deliveryPartnerId && orderPartnerId !== deliveryPartnerId.toString()) {
    const isOffered = Array.isArray(order.dispatch?.offeredTo) && order.dispatch.offeredTo.some(
      (o) => String(o?.partnerId?._id || o?.partnerId) === deliveryPartnerId.toString()
    );
    const isUnassigned = order.dispatch?.status === 'unassigned';
    if (!isOffered && !isUnassigned) {
      throw new ForbiddenError("Not assigned to you");
    }
  }

  if (deliveryPartnerId || restaurantId) {
    const sanitized = sanitizeOrderForExternal(order);
    if (restaurantId && order.pickupOtp) {
      sanitized.pickupOtp = order.pickupOtp;
    }
    if (order.dispatch?.deliveryPartnerId && typeof order.dispatch.deliveryPartnerId === 'object') {
      sanitized.deliveryPartner = order.dispatch.deliveryPartnerId;
    }
    if (deliveryPartnerId) sanitized.offerSecondsLeft = getOfferSecondsLeft(order, deliveryPartnerId);
    return sanitized;
  }

  if (userId) {
    const drop = order.deliveryVerification?.dropOtp || {};
    const secret = String(order.deliveryOtp || "").trim();
    const out = normalizeOrderForClient(hidePendingRider(order));
    delete out.deliveryOtp;
    out.deliveryVerification = {
      ...(order.deliveryVerification || {}),
      dropOtp: {
        required: Boolean(drop.required),
        verified: Boolean(drop.verified),
      },
    };
    if (secret && !["delivered", "cancelled_by_user", "cancelled_by_restaurant", "cancelled_by_admin", "dead"].includes(order.orderStatus)) {
      out.handoverOtp = secret;
    }
    // Installed user apps read rider name/phone from `deliveryPartnerId.*`; send the populated
    // partner there too (all user clients already accept an object via `deliveryPartnerId?._id`).
    if (out.deliveryPartner && typeof out.deliveryPartner === "object" && out.deliveryPartner._id) {
      out.deliveryPartnerId = out.deliveryPartner;
    }
    return out;
  }

  return sanitizeOrderForExternal(order);
}

export async function getDropOtpUser(orderId, userId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");
  const order = await FoodOrder.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  }).select("+deliveryOtp");
  if (!order) throw new NotFoundError("Order not found");

  const phase = order.deliveryState?.currentPhase;
  const isEligible = phase === "at_drop";

  if (!isEligible) {
    throw new ValidationError(
      "OTP will appear once the delivery partner requests it at your location."
    );
  }

  if (!String(order.deliveryOtp || "").trim()) {
    throw new ValidationError(
      "OTP is not available yet. Ask the delivery partner to request OTP again."
    );
  }

  return { otp: order.deliveryOtp };
}

/**
 * Watchdog: Recovers orders stuck in 'assigned' or 'preparing' status for too long.
 * Should be called on server startup.
 */
export async function recoverStuckOrders() {
  const now = new Date();
  const FIVE_MIN = 5 * 60 * 1000;
  const TWO_MIN = 2 * 60 * 1000;

  try {
    // 1. Stuck in 'assigned' (partner never accepted) for > 2m
    const stuckAssigned = await FoodOrder.find({
      'dispatch.status': 'assigned',
      'dispatch.acceptedAt': { $exists: false },
      'dispatch.assignedAt': { $lt: new Date(now - TWO_MIN) },
      orderStatus: { $nin: ['delivered', 'cancelled_by_user', 'cancelled_by_restaurant'] }
    });

    if (stuckAssigned.length > 0) {
      logger.info(`Watchdog: Healing ${stuckAssigned.length} stuck assigned orders.`);
      for (const order of stuckAssigned) {
        if (isFranchiseOfferPending(order)) {
          await releaseFranchiseOffer(order._id, order.dispatch.deliveryPartnerId, { outcome: 'timeout', assignedAt: order.dispatch.assignedAt });
          continue;
        }
        order.dispatch.status = 'unassigned';
        order.dispatch.deliveryPartnerId = null;
        await order.save();
        await dispatchService.cancelPendingDispatchJob(order._id);
        const resumeAttempt = Math.max(1, Number(order.dispatch?.dispatchAttempt || 1));
        await tryAutoAssign(order._id, { attempt: resumeAttempt });
      }
    }

    // 2. Clear old dispatching locks (cleanup in case of crash)
    await FoodOrder.updateMany(
      { 'dispatch.dispatchingAt': { $lt: new Date(now - FIVE_MIN) } },
      { $unset: { 'dispatch.dispatchingAt': '' } }
    );

    // 3. Auto-cancel stale unpaid Razorpay orders (payment never completed)
    const FIFTEEN_MIN = 15 * 60 * 1000;
    const staleUnpaid = await FoodOrder.find({
      'payment.method': 'razorpay',
      'payment.status': 'created',
      orderStatus: 'created',
      'payment.qr.qrId': { $in: [null, ''] },
      createdAt: { $lt: new Date(now - FIFTEEN_MIN) },
    }).select('_id').limit(200).lean();
    const staleUnpaidResult = { modifiedCount: 0 };
    for (const stale of staleUnpaid) {
      // Claim the order first (only one watchdog run can cancel it), then close the money side
      const claimed = await FoodOrder.findOneAndUpdate(
        { _id: stale._id, orderStatus: 'created', 'payment.status': 'created' },
        {
          $set: { orderStatus: 'cancelled_by_user' },
          $push: {
            statusHistory: {
              at: now,
              byRole: 'SYSTEM',
              from: 'created',
              to: 'cancelled_by_user',
              note: 'Auto-cancelled: payment was never completed (15 min timeout)',
            },
          },
        },
      );
      if (!claimed) continue;
      await financeService.expireUnpaidOnlineOrder(stale._id, { reason: 'Payment not completed within 15 minutes' });
      staleUnpaidResult.modifiedCount += 1;
    }
    if (staleUnpaidResult.modifiedCount > 0) {
      logger.info(`Watchdog: Auto-cancelled ${staleUnpaidResult.modifiedCount} stale unpaid Razorpay orders.`);
    }

    // Prepaid QR orders (phone / outside orders): pick up payments the webhook missed, and cancel
    // the ones whose QR ran out. If Razorpay cannot be reached, try again on the next run.
    const qrOrders = await FoodOrder.find({
      'payment.method': 'razorpay',
      'payment.status': 'created',
      orderStatus: 'created',
      'payment.qr.qrId': { $gt: '' },
    }).select('payment.qr.expiresAt').limit(100).lean();
    if (qrOrders.length > 0) {
      const { syncPrepaidQr, cancelUnpaid } = await import('./manualOrder.service.js');
      for (const qrOrder of qrOrders) {
        try {
          const paid = await syncPrepaidQr(qrOrder._id);
          if (!paid && new Date(qrOrder.payment.qr.expiresAt) < now) {
            await cancelUnpaid(qrOrder._id, { note: 'Auto-cancelled: the payment QR expired' });
          }
        } catch (err) {
          logger.warn(`Watchdog: QR check failed for order ${qrOrder._id}: ${err?.message || err}`);
        }
      }
    }

    // 4. Removed 1-hour auto-kill limit as per user request to allow infinite dispatch hunt.

  } catch (err) {
    logger.error(`Watchdog recovery error: ${err.message}`);
  }
}

export async function resyncState(userId, role) {
  const DELIVERY_RESYNC_OFFER_TTL_MS = 60 * 1000;
  if (role === "USER") {
    const order = await FoodOrder.findOne({
      userId: new mongoose.Types.ObjectId(userId),
      orderStatus: {
        $nin: [
          "delivered",
          "cancelled_by_user",
          "cancelled_by_restaurant",
          "cancelled_by_admin",
          "dead"
        ],
      },
      // Exclude unpaid Razorpay orders (payment failed / user closed gateway)
      $nor: [
        { "payment.method": "razorpay", "payment.status": "created" }
      ]
    })
      .select("+deliveryOtp")
      .sort({ createdAt: -1 })
      .lean();

    if (order) {
      const out = normalizeOrderForClient(order);
      // Re-add handover OTP if order is picked up
      if (
        (order.deliveryState?.currentPhase === "at_drop" || order.orderStatus === "picked_up") &&
        order.deliveryOtp
      ) {
        out.handoverOtp = order.deliveryOtp;
      }
      return { activeOrder: out };
    }
    return { activeOrder: null };
  }

  if (role === "DELIVERY_PARTNER") {
    const activeOrder = await FoodOrder.findOne({
      "dispatch.deliveryPartnerId": new mongoose.Types.ObjectId(userId),
      "dispatch.status": "accepted",
      orderStatus: {
        $nin: ["delivered", "cancelled_by_user", "cancelled_by_restaurant", "cancelled_by_admin", "dead"],
      },
    })
      .populate("restaurantId")
      .lean();

    const pendingOfferDocs = await FoodOrder.find({
      orderStatus: { $in: ["confirmed", "preparing", "ready_for_pickup"] },
      "dispatch.offeredTo.partnerId": new mongoose.Types.ObjectId(userId),
      $or: [
        { "dispatch.status": "unassigned" },
        // offered by the rider's own outlet, waiting for them to accept
        { "dispatch.status": "assigned", "dispatch.deliveryPartnerId": new mongoose.Types.ObjectId(userId) },
      ],
    })
      .populate("restaurantId")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    logger.info(`[DeliveryPopupServer] resyncState start rider=${userId} activeOrder=${activeOrder ? (activeOrder.order_id || activeOrder._id?.toString?.() || activeOrder._id) : 'none'} pendingOfferDocs=${pendingOfferDocs.length}`);

    const pendingOffers = [];
    for (const doc of pendingOfferDocs || []) {
      const offers = Array.isArray(doc?.dispatch?.offeredTo) ? doc.dispatch.offeredTo : [];
      const partnerOffers = offers.filter(
        (entry) => String(entry?.partnerId || "") === String(userId),
      );

      if (!partnerOffers.length) {
        logger.info(`[DeliveryPopupServer] resync skip order=${doc.order_id || doc._id} rider=${userId} reason=no_partner_offer_entry`);
        continue;
      }

      const latest = partnerOffers[partnerOffers.length - 1];
      const latestAction = String(latest?.action || "");
      const offeredAt = latest?.at ? new Date(latest.at).getTime() : 0;
      const offerAgeMs = offeredAt && !Number.isNaN(offeredAt) ? Date.now() - offeredAt : null;

      if (latestAction !== "offered") {
        logger.info(`[DeliveryPopupServer] resync skip order=${doc.order_id || doc._id} rider=${userId} reason=latest_action_${latestAction || 'missing'} offerAgeMs=${offerAgeMs ?? 'na'}`);
        continue;
      }

      if (!offeredAt || Number.isNaN(offeredAt)) {
        logger.info(`[DeliveryPopupServer] resync skip order=${doc.order_id || doc._id} rider=${userId} reason=invalid_offer_timestamp`);
        continue;
      }

      if (offerAgeMs > DELIVERY_RESYNC_OFFER_TTL_MS) {
        logger.info(`[DeliveryPopupServer] resync skip order=${doc.order_id || doc._id} rider=${userId} reason=offer_expired offerAgeMs=${offerAgeMs} ttlMs=${DELIVERY_RESYNC_OFFER_TTL_MS}`);
        continue;
      }

      pendingOffers.push({
        ...buildDeliverySocketPayload(doc, doc.restaurantId),
        offeredAt,
        offerSecondsLeft: getOfferSecondsLeft(doc, userId),
      });
      logger.info(`[DeliveryPopupServer] resync include order=${doc.order_id || doc._id} rider=${userId} offerAgeMs=${offerAgeMs}`);
    }

    logger.info(`[DeliveryPopupServer] resyncState result rider=${userId} pendingOffers=${pendingOffers.length}`);

    return {
      activeOrder: activeOrder ? sanitizeOrderForExternal(activeOrder) : null,
      pendingOffers,
    };
  }

  return {};
}

export async function cancelOrder(orderId, userId, reason, refundDestination = "source") {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");

  const allowed = ["created"];
  const timeSinceCreation = Date.now() - new Date(order.createdAt).getTime();
  const isWithin60Seconds = timeSinceCreation <= 65000; // 65 seconds grace period
  
  if (!allowed.includes(order.orderStatus) && !isWithin60Seconds) {
    throw new ValidationError("Order cannot be cancelled after 60 seconds");
  }
  
  if (["delivered", "picked_up", "cancelled_by_user", "cancelled_by_restaurant"].includes(order.orderStatus)) {
      throw new ValidationError("Order cannot be cancelled in its current state");
  }

  const from = order.orderStatus;
  order.orderStatus = "cancelled_by_user";
  pushStatusHistory(order, {
    byRole: "USER",
    byId: userId,
    from,
    to: "cancelled_by_user",
    note: reason || "",
  });

  const normalizedRefundDestination =
    String(refundDestination || "source").toLowerCase() === "wallet"
      ? "wallet"
      : "source";

  await order.save();

  // One finance call settles the money side: unpaid -> closed, paid -> refunded exactly once.
  const settlement = await financeService.settleCancellation(order._id, {
    reason: reason || "",
    actor: { role: "USER", id: userId },
    refundDestination: normalizedRefundDestination,
    source: "user_cancel",
  });
  const refundText = describeRefund(settlement);
  const refreshed = await FoodOrder.findById(order._id);
  if (refreshed) order.payment = refreshed.payment;

  enqueueOrderEvent("order_cancelled_by_user", {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    userId,
    reason: reason || "",
  });

  const refundDetail = refundText;

  await notifyOwnersSafely(
    [
      { ownerType: "USER", ownerId: userId },
      { ownerType: "RESTAURANT", ownerId: order.restaurantId },
    ],
    {
      title: "Order Cancelled ❌",
      body: `Order #${order.order_id || order._id} has been cancelled by the customer. Reason: ${reason || "No reason provided"}.${refundDetail}`,
      image: "https://i.ibb.co/3m2Yh7r/Tuggo-Brand-Image.png",
      data: {
        type: "order_cancelled",
        orderId: String(order._id.toString()),
        orderMongoId: String(order._id),
      },
    },
  );

  // Real-time: status update via socket
  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        message: `Order #${order.order_id || order._id} has been cancelled by the customer. Reason: ${reason || "No reason provided"}.${refundDetail}`
      };
      io.to(rooms.user(userId)).emit("order_status_update", payload);
      io.to(rooms.restaurant(order.restaurantId)).emit("order_status_update", payload);
      
      const assignedRiderId = order.dispatch?.deliveryPartnerId;
      if (assignedRiderId) {
          io.to(rooms.delivery(assignedRiderId)).emit("order_status_update", payload);
          dismissOfferOnCancel(order);
      } else if (Array.isArray(order.dispatch?.offeredTo)) {
          // If cancelled before a rider accepts it, dismiss the popup for everyone it was offered to
          const claimedPayload = {
            orderId: order._id.toString(),
            orderMongoId: order._id?.toString?.(),
            claimedBy: 'cancelled',
          };
          for (const offer of order.dispatch.offeredTo) {
            io.to(rooms.delivery(offer.partnerId)).emit('order_claimed', claimedPayload);
          }
      }
    }
  } catch (err) {
    logger.warn(`cancelOrder socket emit failed: ${err?.message || err}`);
  }

  return normalizeOrderForClient(order);
}

export async function submitOrderRatings(orderId, userId, dto) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  if (String(order.orderStatus) !== "delivered") {
    throw new ValidationError("You can rate only delivered orders");
  }

  const hasDeliveryPartner = !!order.dispatch?.deliveryPartnerId;
  if (hasDeliveryPartner && !dto.deliveryPartnerRating) {
    throw new ValidationError("Delivery partner rating is required");
  }

  const restaurantAlreadyRated = Number.isFinite(
    Number(order?.ratings?.restaurant?.rating),
  );
  const deliveryAlreadyRated = Number.isFinite(
    Number(order?.ratings?.deliveryPartner?.rating),
  );
  if (restaurantAlreadyRated || (hasDeliveryPartner && deliveryAlreadyRated)) {
    throw new ValidationError("Ratings already submitted for this order");
  }

  const now = new Date();
  order.ratings = order.ratings || {};
  order.ratings.restaurant = {
    rating: dto.restaurantRating,
    comment: dto.restaurantComment || "",
    ratedAt: now,
  };

  if (hasDeliveryPartner) {
    order.ratings.deliveryPartner = {
      rating: dto.deliveryPartnerRating,
      comment: dto.deliveryPartnerComment || "",
      ratedAt: now,
    };
  }

  await Promise.all([
    applyAggregateRating(
      FoodRestaurant,
      order.restaurantId,
      dto.restaurantRating,
    ),
    hasDeliveryPartner
      ? applyAggregateRating(
          FoodDeliveryPartner,
          order.dispatch.deliveryPartnerId,
          dto.deliveryPartnerRating,
        )
      : Promise.resolve(),
  ]);

    await order.save();
    enqueueOrderEvent('order_ratings_submitted', {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        userId,
        restaurantRating: dto.restaurantRating,
        deliveryPartnerRating: hasDeliveryPartner ? dto.deliveryPartnerRating : null
    });
}

export async function updateOrderInstructions(orderId, userId, instructions) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  
  const allowedStatuses = ['created', 'confirmed', 'preparing'];
  if (!allowedStatuses.includes(order.orderStatus)) {
    throw new ValidationError("Instructions can no longer be updated for this order");
  }

  order.note = String(instructions || "").trim();
  await order.save();
  return order;
}

// ----- Restaurant -----
function applyRestaurantOrderStatusFilter(filter, statusRaw) {
  const status = typeof statusRaw === "string" ? statusRaw.trim().toLowerCase() : "";
  if (!status || status === "all") return;

  switch (status) {
    case "new":
      filter.orderStatus = { $in: ["created", "confirmed"] };
      break;
    case "preparing":
      filter.orderStatus = "preparing";
      break;
    case "ready":
    case "ready_for_pickup":
      filter.orderStatus = "ready_for_pickup";
      break;
    case "out_for_delivery":
    case "picked_up":
      filter.orderStatus = "picked_up";
      break;
    case "scheduled":
      filter.scheduledAt = { $ne: null };
      filter.orderStatus = {
        $in: ["created", "confirmed", "preparing", "ready_for_pickup"],
      };
      break;
    case "completed":
    case "delivered":
      filter.orderStatus = { $in: ["delivered", "completed"] };
      break;
    case "cancelled":
    case "canceled":
      filter.orderStatus = {
        $in: [
          "cancelled_by_user",
          "cancelled_by_restaurant",
          "cancelled_by_admin",
        ],
      };
      break;
    case "dead":
      filter.orderStatus = "dead";
      break;
    default:
      break;
  }
}

export async function listOrdersRestaurant(restaurantId, query) {
  const page = parseQueryPage(query.page, 1);
  const limit = parseQueryLimit(query.limit, 30, 100);
  const skip = (page - 1) * limit;
  const filter = {
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
    $or: [
      { "payment.method": { $in: ["cash", "wallet", "razorpay_qr"] } },
      { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
      { orderStatus: { $in: ["confirmed", "preparing", "ready_for_pickup", "picked_up", "delivered"] } },
    ],
  };
  applyRestaurantOrderStatusFilter(filter, query.status);

  // Header search: order ID, dish name, or customer name / phone.
  const search = String(query.search || '').trim().slice(0, 100);
  if (search) {
    const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const matchingUsers = await FoodUser.find({ $or: [{ name: rx }, { phone: rx }] })
      .select('_id')
      .limit(200)
      .lean();
    const searchOr = [{ order_id: rx }, { orderId: rx }, { 'items.name': rx }];
    if (/^[0-9a-fA-F]{24}$/.test(search)) searchOr.push({ _id: new mongoose.Types.ObjectId(search) });
    if (matchingUsers.length) searchOr.push({ userId: { $in: matchingUsers.map((u) => u._id) } });
    filter.$and = [...(filter.$and || []), { $or: searchOr }];
  }

  const [docs, total] = await Promise.all([
    FoodOrder.find(filter)
      .populate("userId", "name phone email profileImage isSubscribed subscriptionPlanName subscriptionBadge")
      .populate("dispatch.deliveryPartnerId", "name fullName phone phoneNumber rating totalRatings profilePhoto profileImage avatar vehicle vehicleNumber vehicleType")
      .sort({ isPriority: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .select('+pickupOtp')
      .lean(),
    FoodOrder.countDocuments(filter),
  ]);

  // Outlet pin: start of the "Map" route link, and the base for the distance fallback below.
  const restCoords = docs.length
    ? (await FoodRestaurant.findById(restaurantId).select('location').lean())?.location?.coordinates
    : null;
  // Older orders have no stored distance: fall back to a straight-line estimate from the outlet.
  const distanceFor = (d) => {
    if (Number.isFinite(d.deliveryDistanceKm)) return d.deliveryDistanceKm;
    const drop = d.deliveryAddress?.location?.coordinates;
    if (restCoords?.length !== 2 || drop?.length !== 2) return null;
    const km = haversineKm(restCoords[1], restCoords[0], drop[1], drop[0]);
    return Number.isFinite(km) ? Math.round(km * 100) / 100 : null;
  };

  const paginated = buildPaginatedResult({
    docs: docs.map((d) => {
      const o = normalizeOrderForClient(d);
      if (d.pickupOtp) o.pickupOtp = d.pickupOtp;
      o.deliveryDistanceKm = distanceFor(d);
      o.restaurantLocation = restCoords?.length === 2 ? { coordinates: restCoords } : null;
      o.isFranchiseDelivery = d.dispatch?.mode === 'franchise_own';
      return o;
    }),
    total,
    page,
    limit,
  });
  return { ...paginated, orders: paginated.data };
}

export async function updateOrderStatusRestaurant(
  orderId,
  restaurantId,
  orderStatus,
  note = ""
) {
  const identity = buildOrderIdentityFilter(orderId);
  let order = await FoodOrder.findOne({
    ...identity,
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
  });
  if (!order) throw new NotFoundError("Order not found");
  const from = order.orderStatus;
  if (!isStatusAdvance(from, orderStatus)) {
      throw new ValidationError(`Current order status '${from}' is further ahead than '${orderStatus}'. Order cannot be moved backwards.`);
  }
  order.orderStatus = orderStatus;
  pushStatusHistory(order, {
    byRole: "RESTAURANT",
    byId: restaurantId,
    from,
    to: orderStatus,
    note: note || ""
  });
  await order.save();

  // Custom messages / titles for status updates
  let title = `Order ${order._id.toString()} updated`;
  let body = `Status changed to ${String(orderStatus).replace(/_/g, " ")}`;

  if (orderStatus === "confirmed") {
    title = "Order Accepted! 🧑‍🍳";
    body = "The restaurant has accepted your order and is starting to prepare it.";
  } else if (orderStatus === "preparing") {
    title = "Food is being prepared! 🍳";
    body = "Your food is currently being prepared by the restaurant.";
  } else if (orderStatus === "ready_for_pickup") {
    title = "Food is ready! 🛍️";
    body = "Your order is ready and waiting to be picked up.";
  } else if (String(orderStatus).includes("cancel")) {
    const isOnlinePaid = order.payment.method === "razorpay" && (order.payment.status === "paid" || order.payment.status === "refunded");
    const refundDetail = isOnlinePaid ? ` Your refund of ₹${order.pricing.total} is being processed and will be credited to your original payment method within 5-7 working days.` : "";
    
    title = "Order Cancelled ❌";
    body = `Unfortunately, your order has been cancelled by the restaurant.${refundDetail}`;
  }

  // Real-time: status update to restaurant room.
  try {
    const io = getIO();
    if (io) {
      console.log(
        `[DEBUG] Emitting status update to restaurant ${restaurantId} and user ${order.userId}: ${orderStatus}`,
      );
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        deliveryState: order.deliveryState,
        deliveryVerification:
          order.deliveryVerification?.toObject?.() || order.deliveryVerification,
        dispatch: order.dispatch,
        title,
        message: body,
      };
      
      const restRoom = rooms.restaurant(restaurantId);
      const userRoom = rooms.user(order.userId);
      
      console.log(`[DEBUG] Emitting order_status_update to rooms: ${restRoom}, ${userRoom}`);
      io.to(restRoom).emit("order_status_update", payload);
      io.to(userRoom).emit("order_status_update", payload);
      
      // Notify assigned rider via socket if they exist
      const assignedRiderId = order.dispatch?.deliveryPartnerId;
      if (assignedRiderId) {
          const riderRoom = rooms.delivery(assignedRiderId);
          console.log(`[DEBUG] Emitting order_status_update to rider room: ${riderRoom}`);
          io.to(riderRoom).emit("order_status_update", payload);
          if (String(orderStatus).includes('cancel')) dismissOfferOnCancel(order);
      } else if (String(orderStatus).includes('cancel') && Array.isArray(order.dispatch?.offeredTo)) {
          // If order is cancelled BEFORE a rider accepts it, dismiss the popup for everyone it was offered to
          const claimedPayload = {
            orderId: order._id.toString(),
            orderMongoId: order._id?.toString?.(),
            claimedBy: 'cancelled',
          };
          for (const offer of order.dispatch.offeredTo) {
            io.to(rooms.delivery(offer.partnerId)).emit('order_claimed', claimedPayload);
          }
          void clearDeliveryOffersForOrder(order);
      }
    }

    const notifyList = [
      { ownerType: "USER", ownerId: order.userId },
      { ownerType: "RESTAURANT", ownerId: restaurantId },
    ];

    const assignedRiderId = order.dispatch?.deliveryPartnerId;
    if (assignedRiderId) {
      notifyList.push({ ownerType: "DELIVERY_PARTNER", ownerId: assignedRiderId });
    }

    let riderTitle = `Order #${order.order_id || order._id} updated`;
    let riderBody = `The order status is now ${String(orderStatus).replace(/_/g, " ")}.`;

    if (String(orderStatus).includes("cancel")) {
      riderTitle = "Order Cancelled ❌";
      riderBody = `Order #${order.order_id || order._id} has been cancelled. Please stop your current task.`;
      
    }

    void notifyOwnersSafely(
      notifyList,
      {
        title: title,
        body: body,
        image: "https://i.ibb.co/3m2Yh7r/Tuggo-Brand-Image.png",
        data: {
          type: "order_status_update",
          orderId: order._id.toString(),
          orderMongoId: order._id?.toString?.() || "",
          orderStatus: String(orderStatus || ""),
          link: `/food/user/orders/${order._id?.toString?.() || ""}`,
        },
      },
    );
  } catch (err) {
    console.error("[DEBUG] Error emitting status update to restaurant:", err);
  }

  // Real-time: delivery request / ready notifications.
  try {
    const io = getIO();
    // Franchise own-delivery orders are assigned by hand from the panel: never hunt platform riders.
    const isFranchiseOwnOrder = order.dispatch?.mode === "franchise_own";

    // 1. When restaurant ACCEPTS the order (status becomes "preparing" or "confirmed")
    // -> Immediately hunt and notify nearby delivery partners so a rider can accept early!
    if (
      !isFranchiseOwnOrder &&
      (String(orderStatus) === "preparing" || String(orderStatus) === "confirmed") &&
      String(from) !== "preparing" && String(from) !== "ready_for_pickup" && String(from) !== "ready"
    ) {
      console.log(`[DEBUG] Order ${order._id.toString()} accepted by restaurant (${orderStatus}). Triggering delivery dispatch hunt.`);
      const assignedId = order.dispatch?.deliveryPartnerId?.toString?.() || order.dispatch?.deliveryPartnerId;
      const isAlreadyAccepted = order.dispatch?.status === 'accepted' && order.dispatch?.acceptedAt && assignedId;
      if (!isAlreadyAccepted) {
        try {
          await dispatchService.resetDispatchForFreshHunt(order._id);
          await dispatchService.tryAutoAssign(order._id, { attempt: 1 });
          const fresh = await FoodOrder.findById(order._id);
          if (fresh) order = fresh;
        } catch (err) {
          console.error(`[DEBUG] Auto-assign on order accept failed:`, err);
        }
      }
    }

    // 2. When food is PREPARED (ready_for_pickup or ready) -> notify delivery partner or trigger fresh dispatch hunt!
    if (
      (String(orderStatus) === "ready_for_pickup" || String(orderStatus) === "ready") &&
      (String(from) !== "ready_for_pickup" && String(from) !== "ready")
    ) {
      console.log(`[DEBUG] Food is prepared! Order ${order._id.toString()} status changed to '${orderStatus}'. Triggering delivery notification / dispatch.`);
      const assignedId = order.dispatch?.deliveryPartnerId?.toString?.() || order.dispatch?.deliveryPartnerId;
      const currentDispatchStatus = order.dispatch?.status;
      const isAlreadyAccepted = currentDispatchStatus === 'accepted' && order.dispatch?.acceptedAt && assignedId;

      if (isAlreadyAccepted) {
        if (io) {
          console.log(`[DEBUG] Notifying assigned partner ${assignedId} that order is ready for pickup.`);
          const restaurant = await FoodRestaurant.findById(order.restaurantId).select('restaurantName location addressLine1 area city state').lean();
          const payload = buildDeliverySocketPayload(order, restaurant);
          logger.info(
            `[DeliveryDispatch] Emitting order_ready to ${rooms.delivery(assignedId)} for order ${order._id.toString()}`,
          );
          io.to(rooms.delivery(assignedId)).emit('order_ready', payload);
        }
      } else if (!isFranchiseOwnOrder) {
        // Fresh hunt for delivery partners now that food is ready
        console.log(`[DEBUG] Order ${order._id.toString()} is prepared. Triggering FRESH delivery dispatch to nearby riders.`);
        try {
          await dispatchService.resetDispatchForFreshHunt(order._id);
          await dispatchService.tryAutoAssign(order._id, { attempt: 1 });
          const fresh = await FoodOrder.findById(order._id);
          if (fresh) order = fresh;
        } catch (err) {
          console.error(`[DEBUG] Auto-assign on food ready failed:`, err);
        }
      }
    }
  } catch (err) {
    console.error('[DEBUG] Error in delivery notification logic:', err);
  }

    enqueueOrderEvent('restaurant_order_status_updated', {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        restaurantId,
        from,
        to: orderStatus
    });

    // Cancelled by the restaurant -> settle the money side exactly once.
    if (String(orderStatus).includes("cancel")) {
      try {
        await financeService.settleCancellation(order._id, {
          reason: "Order cancelled by restaurant",
          actor: { role: "RESTAURANT", id: restaurantId },
          refundDestination: "source",
          source: "restaurant_cancel",
        });
        const refreshed = await FoodOrder.findById(order._id);
        if (refreshed) order = refreshed;
      } catch (err) {
        logger.error(`Restaurant cancel settlement failed for order ${order._id}: ${err?.message || err}`);
      }
    }

    return normalizeOrderForClient(order);
}

/**
 * Manually re-trigger delivery partner search for a restaurant order.
 * Only allowed if status is preparing/ready and no partner has accepted yet.
 */
export async function resendDeliveryNotificationRestaurant(orderId, restaurantId, options = {}) {
  return dispatchService.resendDeliveryNotificationRestaurant(orderId, restaurantId, options);
}

export async function resendDeliveryNotificationAdmin(orderId, options = {}) {
  return dispatchService.resendDeliveryNotificationAdmin(orderId, options);
}

export async function getCurrentTripDelivery(deliveryPartnerId) {
  return deliveryService.getCurrentTripDelivery(deliveryPartnerId);
}

export async function getActiveOrdersDelivery(deliveryPartnerId) {
  return deliveryService.getActiveOrdersDelivery(deliveryPartnerId);
}

export async function getDeliveredOrdersDelivery(deliveryPartnerId, query) {
  return deliveryService.getDeliveredOrdersDelivery(deliveryPartnerId, query);
}


// ----- Delivery: available, accept, reject, status -----
export async function listOrdersAvailableDelivery(deliveryPartnerId, query) {
  return deliveryService.listOrdersAvailableDelivery(deliveryPartnerId, query);
}

export async function acceptOrderDelivery(orderId, deliveryPartnerId) {
  return deliveryService.acceptOrderDelivery(orderId, deliveryPartnerId);
}

export async function rejectOrderDelivery(orderId, deliveryPartnerId) {
  return deliveryService.rejectOrderDelivery(orderId, deliveryPartnerId);
}

export async function passOrderOfferDelivery(orderId, deliveryPartnerId) {
  return deliveryService.passOrderOfferDelivery(orderId, deliveryPartnerId);
}

export async function confirmReachedPickupDelivery(orderId, deliveryPartnerId) {
  return deliveryService.confirmReachedPickupDelivery(orderId, deliveryPartnerId);
}

/**
 * Slide to confirm pickup (Bill uploaded)
 */
export async function confirmPickupDelivery(
  orderId,
  deliveryPartnerId,
  billImageUrl,
  otp
) {
  return deliveryService.confirmPickupDelivery(
    orderId,
    deliveryPartnerId,
    billImageUrl,
    otp
  );
}

export async function requestPickupOtp(orderId, deliveryPartnerId) {
  return deliveryService.requestPickupOtp(orderId, deliveryPartnerId);
}

export async function confirmReachedDropDelivery(orderId, deliveryPartnerId) {
  return deliveryService.confirmReachedDropDelivery(orderId, deliveryPartnerId);
}

export async function verifyDropOtpDelivery(orderId, deliveryPartnerId, otp) {
  return deliveryService.verifyDropOtpDelivery(orderId, deliveryPartnerId, otp);
}

export async function completeDelivery(orderId, deliveryPartnerId, body = {}) {
  return deliveryService.completeDelivery(orderId, deliveryPartnerId, body);
}



export async function updateOrderStatusDelivery(orderId, deliveryPartnerId, orderStatus) {
  return deliveryService.updateOrderStatusDelivery(orderId, deliveryPartnerId, orderStatus);
}

// ----- COD QR collection -----
export async function createCollectQr(orderId, deliveryPartnerId) {
  return paymentService.createCollectQr(orderId, deliveryPartnerId);
}

export async function getPaymentStatus(orderId, deliveryPartnerId) {
  return paymentService.getPaymentStatus(orderId, deliveryPartnerId);
}

// ----- Admin -----
export async function listOrdersAdmin(query) {
  const { page, limit, skip } = buildPaginationOptions(query);
  const filter = {};

  const rawStatus =
    typeof query.status === "string" ? query.status.trim().toLowerCase() : "";
  const cancelledBy =
    typeof query.cancelledBy === "string"
      ? query.cancelledBy.trim().toLowerCase()
      : "";
  const restaurantIdRaw =
    typeof query.restaurantId === "string" ? query.restaurantId.trim() : "";
  const startDateRaw =
    typeof query.startDate === "string" ? query.startDate.trim() : "";
  const endDateRaw =
    typeof query.endDate === "string" ? query.endDate.trim() : "";

  if (rawStatus && rawStatus !== "all") {
    switch (rawStatus) {
      case "pending":
        filter.orderStatus = { $in: ["created", "pending"] };
        break;
      case "accepted":
        filter.orderStatus = "confirmed";
        break;
      case "processing":
        filter.orderStatus = { $in: ["preparing", "ready_for_pickup"] };
        break;
      case "food-on-the-way":
        filter.orderStatus = { $in: ["picked_up", "reached_drop"] };
        break;
      case "delivered":
        filter.orderStatus = "delivered";
        break;
      case "canceled":
      case "cancelled":
        filter.orderStatus = {
          $in: [
            "cancelled_by_user",
            "cancelled_by_restaurant",
            "cancelled_by_admin",
            "dead"
          ],
        };
        break;
      case "restaurant-cancelled":
        filter.orderStatus = "cancelled_by_restaurant";
        break;
      case "payment-failed":
        filter["payment.status"] = "failed";
        break;
      case "refunded":
        filter["payment.status"] = "refunded";
        break;
      case "offline-payments":
        filter["payment.method"] = "cash";
        filter.orderStatus = { $in: ["created", "confirmed", "delivered"] };
        break;
      case "scheduled":
        filter.scheduledAt = { $ne: null };
        break;
      default:
        break;
    }
  }

  if (cancelledBy) {
    if (cancelledBy === "restaurant") {
      filter.orderStatus = "cancelled_by_restaurant";
    } else if (cancelledBy === "user" || cancelledBy === "customer") {
      filter.orderStatus = "cancelled_by_user";
    }
  }

  if (restaurantIdRaw && mongoose.Types.ObjectId.isValid(restaurantIdRaw)) {
    filter.restaurantId = new mongoose.Types.ObjectId(restaurantIdRaw);
  }

  if (startDateRaw || endDateRaw) {
    const createdAt = {};
    const start = startDateRaw ? new Date(startDateRaw) : null;
    const end = endDateRaw ? new Date(endDateRaw) : null;
    if (start && !Number.isNaN(start.getTime())) {
      createdAt.$gte = start;
    }
    if (end && !Number.isNaN(end.getTime())) {
      createdAt.$lte = end;
    }
    if (Object.keys(createdAt).length > 0) {
      filter.createdAt = createdAt;
    }
  }

  const [docs, total] = await Promise.all([
    FoodOrder.find(filter)
      .select("+deliveryOtp")
      .populate("userId", "name phone email flag codEnabled")
      .populate("restaurantId", "restaurantName area city ownerPhone")
      .populate("dispatch.deliveryPartnerId", "name phone")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    FoodOrder.countDocuments(filter),
  ]);

  const customerIds = [...new Set(docs.map(d => d.userId?._id?.toString()).filter(Boolean))].map(id => new mongoose.Types.ObjectId(id));
  const orderCountAgg = customerIds.length > 0
    ? await FoodOrder.aggregate([
      { $match: { userId: { $in: customerIds } } },
      { $group: { _id: "$userId", count: { $sum: 1 } } },
    ])
    : [];
  const orderCountMap = new Map(orderCountAgg.map(x => [String(x._id), x.count]));

  const enrichedDocs = docs.map(d => ({
    ...d,
    customerFlag: d.userId?.flag === 'red' ? 'red' : 'green',
    customerOrderCount: orderCountMap.get(String(d.userId?._id)) || 0,
  }));

  const paginated = buildPaginatedResult({ docs: enrichedDocs.map(d => normalizeOrderForClient(d)), total, page, limit });
  return { ...paginated, orders: paginated.data };
}

export async function assignDeliveryPartnerAdmin(
  orderId,
  deliveryPartnerId,
  adminId,
) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne(identity);
  if (!order) throw new NotFoundError("Order not found");
  
  if (order.dispatch?.deliveryPartnerId && order.dispatch?.status === "accepted") {
    throw new ValidationError("Order already assigned to another partner");
  }

  const cancellableStatuses = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin', 'dead', 'delivered'];
  if (cancellableStatuses.includes(order.orderStatus)) {
    throw new ValidationError("Order is cancelled or delivered, cannot assign delivery partner");
  }

  const partner = await FoodDeliveryPartner.findById(deliveryPartnerId)
    .select("status availabilityStatus restaurantId")
    .lean();
  if (!partner || partner.status !== "approved" || partner.availabilityStatus !== "online")
    throw new ValidationError("Delivery partner is not available or offline");

  // Franchise-own orders carry no rider pay, so only that franchise's riders may take them;
  // platform orders go only to platform riders.
  const isFranchiseOwnOrder = order.dispatch?.mode === "franchise_own";
  const isOwnRider = partner.restaurantId && String(partner.restaurantId) === String(order.restaurantId);
  if (isFranchiseOwnOrder && !isOwnRider) {
    throw new ValidationError("This franchise delivers with its own riders. Assign one of the franchise's delivery partners.");
  }
  if (!isFranchiseOwnOrder && partner.restaurantId) {
    throw new ValidationError("This delivery partner belongs to a franchise and cannot take platform orders.");
  }

  const capacity = await getDeliveryPartnerOrderCapacity(deliveryPartnerId);
  if (!capacity.canAcceptMore) {
    throw new ValidationError(
      `Delivery partner has reached their active order limit (${capacity.activeOrderCount}/${capacity.effectiveLimit})`
    );
  }

  const paymentMethod = String(order.payment?.method || order.paymentMethod || 'cash').toLowerCase();
  // Cash on a franchise-own order goes to the franchise, not admin, so the admin cash limit does not apply.
  if (paymentMethod === 'cash' && !isFranchiseOwnOrder) {
      const { getPartnerCashCapacity } = await import('./order-delivery.service.js');
      const partnerCapacity = await getPartnerCashCapacity(deliveryPartnerId);
      const orderAmount = Math.max(0, Number(order.pricing?.total || 0));
      if (!partnerCapacity.hasCapacity || Number(partnerCapacity.availableCashLimit || 0) < orderAmount) {
          throw new ValidationError('Delivery partner cash limit exceeded for this COD order.');
      }
  }

  const now = new Date();
  order.dispatch.status = 'accepted';
  order.dispatch.deliveryPartnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
  order.dispatch.assignedAt = now;
  order.dispatch.acceptedAt = now;
  
  pushStatusHistory(order, { byRole: 'ADMIN', byId: adminId, from: 'assigned', to: 'accepted', note: 'Manually assigned by admin' });
  await order.save();

  // Call the same post-acceptance logic
  try {
      // Firebase update
      const restLoc = order.restaurantId ? (await FoodRestaurant.findById(order.restaurantId).select('location').lean())?.location?.coordinates : null;
      const userLoc = order.deliveryAddress?.location?.coordinates;
      if (restLoc?.[0] && userLoc?.[0]) {
          const { fetchPolyline } = await import('../utils/googleMaps.js');
          const polyline = await fetchPolyline({ lat: restLoc[1], lng: restLoc[0] }, { lat: userLoc[1], lng: userLoc[0] });
          const { getFirebaseDB } = await import('../../../../config/firebase.js');
          const db = getFirebaseDB();
          if (db) {
             await db.ref(`active_orders/${order._id.toString()}`).set({
                polyline, lat: restLoc[1], lng: restLoc[0],
                boy_lat: restLoc[1], boy_lng: restLoc[0],
                restaurant_lat: restLoc[1], restaurant_lng: restLoc[0],
                customer_lat: userLoc[1], customer_lng: userLoc[0],
                status: 'accepted', last_updated: Date.now(),
             });
          }
      }

      const { getIO, rooms } = await import('../../../../config/socket.js');
      const io = getIO();
      if (io) {
          const payload = { orderMongoId: order._id.toString(), orderId: order._id.toString(), orderStatus: order.orderStatus, dispatchStatus: order.dispatch?.status };
          io.to(rooms.delivery(deliveryPartnerId)).emit('order_status_update', payload);
          io.to(rooms.restaurant(order.restaurantId)).emit('order_status_update', payload);
          io.to(rooms.user(order.userId)).emit('order_status_update', payload);
          io.to('all_delivery').emit('order_claimed', { orderId: order._id.toString(), claimedBy: deliveryPartnerId });
      }

      // FCM Notify Partner
      await notifyOwnerSafely(
          { ownerType: 'DELIVERY_PARTNER', ownerId: deliveryPartnerId },
          { title: 'New Order Assigned! 🚀', body: `Admin manually assigned order #${order._id.toString()} to you.`, data: { type: 'delivery_accepted', orderId: order._id.toString() } }
      );
  } catch(e) {
      console.error("Post manual assignment logic failed", e);
  }

  enqueueOrderEvent('delivery_accepted', {
      orderMongoId: order._id?.toString?.(),
      orderId: order._id.toString(),
      deliveryPartnerId,
      dispatchStatus: order.dispatch?.status,
      orderStatus: order.orderStatus,
  });

  return normalizeOrderForClient(order);
}

export async function updateOrderStatusAdmin(orderId, adminId, orderStatus, note = "") {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  let order = await FoodOrder.findOne(identity);
  if (!order) throw new NotFoundError("Order not found");

  const from = order.orderStatus;
  
  // Allow admin to move it backward or forward, but let's at least log it
  order.orderStatus = orderStatus;

  if (orderStatus === 'delivered') {
    // Payment state is NOT touched here — the finance service records it below.
    if (!order.deliveryState) order.deliveryState = {};
    order.deliveryState.status = 'delivered';
    order.deliveryState.currentPhase = 'delivered';
    if (!order.deliveryState.deliveredAt) order.deliveryState.deliveredAt = new Date();
    order.markModified('deliveryState');
  }

  pushStatusHistory(order, {
    byRole: "ADMIN",
    byId: adminId,
    from,
    to: orderStatus,
    note: note || "Status updated by admin"
  });
  await order.save();

  // Keep the finance record in step with the admin's decision (through the finance service)
  try {
    const adminActor = { role: "ADMIN", id: adminId };
    if (orderStatus === 'delivered') {
      const method = String(order.payment?.method || 'cash').toLowerCase();
      if (method === 'cash' || method === 'razorpay_qr') {
        // COD collected at the door, confirmed by admin
        await financeService.capturePayment(order._id, {
          method,
          source: 'admin_marked_delivered',
          actor: adminActor,
          note: 'Admin marked order as delivered',
        });
      } else {
        await financeService.recordHistory(order._id, 'admin_marked_delivered', {
          note: 'Admin marked order as delivered (online payment state unchanged)',
          actor: adminActor,
        });
      }
    } else if (String(orderStatus).includes('cancel') || orderStatus === 'dead') {
      await financeService.settleCancellation(order._id, {
        reason: note || orderStatus,
        actor: adminActor,
        refundDestination: 'source',
        source: 'admin_cancel',
      });
    }
    const synced = await FoodOrder.findById(order._id);
    if (synced) order.payment = synced.payment;
  } catch (txErr) {
    logger.warn(`Failed to sync finance record on admin order status update: ${txErr?.message || txErr}`);
  }

  try {
    const { getIO, rooms } = await import('../../../../config/socket.js');
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        title: `Order updated by Admin`,
        message: `Status changed to ${String(orderStatus).replace(/_/g, " ")}`,
        updatedBy: 'ADMIN'
      };
      io.to(rooms.restaurant(order.restaurantId)).emit("order_status_update", payload);
      io.to(rooms.user(order.userId)).emit("order_status_update", payload);
      if (order.dispatch?.deliveryPartnerId) {
          io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_status_update", payload);
          if (String(orderStatus).includes('cancel') || orderStatus === 'dead') dismissOfferOnCancel(order);
      } else if (String(orderStatus).includes('cancel') && Array.isArray(order.dispatch?.offeredTo)) {
        const claimedPayload = {
          orderId: order._id.toString(),
          orderMongoId: order._id?.toString?.(),
          claimedBy: 'cancelled',
        };
        for (const offer of order.dispatch.offeredTo) {
          io.to(rooms.delivery(offer.partnerId)).emit('order_claimed', claimedPayload);
        }
      }
    }

    if (String(orderStatus).includes('cancel') || String(orderStatus) === 'delivered') {
      await dispatchService.cancelPendingDispatchJob(order._id);
      if (String(orderStatus).includes('cancel')) {
        void clearDeliveryOffersForOrder(order);
      }
    }

    // Real-time: delivery request / ready notifications.
    if (
      (String(orderStatus) === "ready_for_pickup" || String(orderStatus) === "ready") && 
      (String(from) !== "ready_for_pickup" && String(from) !== "ready")
    ) {
      console.log(
        `[DEBUG] Admin marked order ${order._id.toString()} as '${orderStatus}' (Food Prepared). Triggering FRESH delivery dispatch.`
      );
      try {
        const currentDispatchStatus = order.dispatch?.status;
        const isAlreadyAccepted = currentDispatchStatus === 'accepted' && order.dispatch?.acceptedAt;
        
        // Franchise-own orders are assigned by hand: a reset would silently drop a rider's pending offer
        if (!isAlreadyAccepted && order.dispatch?.mode !== 'franchise_own') {
          await dispatchService.resetDispatchForFreshHunt(order._id);
          await dispatchService.tryAutoAssign(order._id, { attempt: 1 });
          order = await FoodOrder.findById(order._id);
        }
      } catch (err) {
        console.error(`[DEBUG] Auto-assign in updateOrderStatusAdmin failed:`, err);
      }
    }
  } catch (err) {
    logger.warn(`Admin update order socket emit failed: ${err?.message || err}`);
  }

  enqueueOrderEvent('order_status_updated_by_admin', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    adminId,
    from,
    to: orderStatus
  });

  return normalizeOrderForClient(order);
}

export async function deleteOrderAdmin(orderId, adminId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await FoodOrder.findOne(identity).lean();
  if (!order) throw new NotFoundError("Order not found");

  // A recorded payment is a financial record: it must never be deleted along with the order.
  const financeRecord = await FoodTransaction.findOne({ orderId: order._id }).select('status refund.status').lean();
  if (financeRecord && (financeRecord.status === 'captured' || financeRecord.status === 'refunded' || ['initiated', 'pending'].includes(financeRecord.refund?.status))) {
    throw new ValidationError("This order has a recorded payment and cannot be deleted. Cancel it instead.");
  }

  // Keep support tickets but detach deleted order reference.
  await Promise.all([
    FoodSupportTicket.updateMany(
      { orderId: order._id },
      { $set: { orderId: null } },
    ),
    FoodTransaction.deleteOne({
      $or: [{ orderId: order._id }, { orderReadableId: String(order._id.toString()) }],
    }),
    FoodOrder.deleteOne({ _id: order._id }),
  ]);

  // Remove realtime tracking node if present.
  try {
    const db = getFirebaseDB();
    if (db && order?.orderId) {
      await db.ref(`active_orders/${order._id.toString()}`).remove();
    }
  } catch (err) {
    logger.warn(`Delete order firebase cleanup failed: ${err?.message || err}`);
  }

  // Notify connected apps so stale UI entries can disappear without refresh.
  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: String(order._id),
        orderId: String(order._id.toString() || ""),
        deletedBy: "ADMIN",
        adminId: adminId ? String(adminId) : null,
      };

      if (order.userId) io.to(rooms.user(order.userId)).emit("order_deleted", payload);
      if (order.restaurantId) io.to(rooms.restaurant(order.restaurantId)).emit("order_deleted", payload);
      if (order.dispatch?.deliveryPartnerId) {
        io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_deleted", payload);
      }
    }
  } catch (err) {
    logger.warn(`Delete order socket emit failed: ${err?.message || err}`);
  }

  enqueueOrderEvent("order_deleted_by_admin", {
    orderMongoId: String(order._id),
    orderId: String(order._id.toString() || ""),
    adminId: adminId ? String(adminId) : null,
  });

  return {
    deleted: true,
    orderId: String(order._id.toString() || ""),
    orderMongoId: String(order._id),
  };
}

/**
 * Automatically cancels an unaccepted order when the restaurant does not respond/pickup OBD call.
 * Performs atomic status transition, automated refunds (Razorpay/Wallet), dispatch cleanup,
 * and sends polite FCM push notification and socket update to the user.
 * 
 * @param {string|mongoose.Types.ObjectId} orderMongoId 
 * @param {string} [reason]
 * @returns {Promise<{ success: boolean, order?: any, error?: string }>}
 */
export async function autoCancelUnresponsiveOrder(orderMongoId, reason = 'Restaurant did not respond to automated call alerts') {
  if (!orderMongoId) return { success: false, error: 'Missing order ID' };

  // 1. Atomic claim: Only cancel if status is strictly 'created'
  const order = await FoodOrder.findOneAndUpdate(
    {
      _id: orderMongoId,
      orderStatus: 'created'
    },
    {
      $set: {
        orderStatus: 'cancelled_by_restaurant',
        cancellationReason: reason,
        'callAlert.autoCancelStatus': 'cancelled',
        'callAlert.autoCancelledAt': new Date(),
        'callAlert.autoCancelReason': reason
      },
      $push: {
        statusHistory: {
          byRole: 'SYSTEM',
          from: 'created',
          to: 'cancelled_by_restaurant',
          note: reason,
          timestamp: new Date()
        }
      }
    },
    { new: true }
  ).populate('restaurantId', 'restaurantName name');

  if (!order) {
    // Order was already accepted, cancelled, or transitioned
    return { success: false, error: 'Order not in created status or already processed' };
  }

  const restaurantName = order.restaurantId?.restaurantName || order.restaurantId?.name || 'the restaurant';
  const orderCode = order.order_id || order._id;
  // 2. Settle the money side (unpaid -> closed, paid -> refunded exactly once)
  let refundDetailText = '';
  try {
    const settlement = await financeService.settleCancellation(order._id, {
      reason: `Auto-cancelled by system: ${reason}`,
      actor: { role: 'SYSTEM' },
      refundDestination: 'source',
      source: 'auto_cancel',
    });
    refundDetailText = describeRefund(settlement);
  } catch (err) {
    logger.error(`[AutoCancel] Settlement failed for order ${orderCode}: ${err?.message || err}`);
  }

  // 4. Clear any delivery offers & rider notifications
  try {
    const io = getIO();
    if (io) {
      const claimedPayload = {
        orderId: order._id.toString(),
        orderMongoId: order._id.toString(),
        claimedBy: 'cancelled'
      };
      if (Array.isArray(order.dispatch?.offeredTo)) {
        for (const offer of order.dispatch.offeredTo) {
          io.to(rooms.delivery(offer.partnerId)).emit('order_claimed', claimedPayload);
        }
      }
      void clearDeliveryOffersForOrder(order);
    }
  } catch (err) {
    logger.warn(`[AutoCancel] Delivery offers clear failed: ${err?.message || err}`);
  }

  // 5. Send Polite FCM Push Notification to Customer App
  const politeTitle = "We're so sorry! Order Update 😔";
  const politeBody = `We sincerely apologize, but ${restaurantName} is currently unable to accept your order #${orderCode}. We've cancelled it so you don't wait.${refundDetailText} Please explore other delicious restaurants near you!`;

  try {
    await notifyOwnersSafely(
      [
        { ownerType: 'USER', ownerId: order.userId },
        { ownerType: 'RESTAURANT', ownerId: order.restaurantId?._id || order.restaurantId }
      ],
      {
        title: politeTitle,
        body: politeBody,
        image: 'https://i.ibb.co/3m2Yh7r/Tuggo-Brand-Image.png',
        dataOnly: false,
        data: {
          type: 'order_cancelled',
          orderId: order._id.toString(),
          orderMongoId: order._id.toString(),
          orderStatus: 'cancelled_by_restaurant',
          cancelReason: 'restaurant_unresponsive',
          link: `/food/user/orders/${order._id.toString()}`
        }
      }
    );
  } catch (err) {
    logger.warn(`[AutoCancel] Push notification failed: ${err?.message || err}`);
  }

  // 6. Real-time Socket status update
  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: order._id.toString(),
        orderId: order._id.toString(),
        orderStatus: 'cancelled_by_restaurant',
        title: politeTitle,
        message: politeBody
      };
      io.to(rooms.user(order.userId)).emit('order_status_update', payload);
      io.to(rooms.restaurant(order.restaurantId?._id || order.restaurantId)).emit('order_status_update', payload);
    }
  } catch (err) {
    logger.warn(`[AutoCancel] Socket status update failed: ${err?.message || err}`);
  }

  // 7. Enqueue audit event
  enqueueOrderEvent('order_cancelled_by_system', {
    orderMongoId: order._id.toString(),
    orderId: order._id.toString(),
    restaurantId: String(order.restaurantId?._id || order.restaurantId || ''),
    reason
  });

  logger.info(`[AutoCancel] Order #${orderCode} auto-cancelled successfully due to restaurant non-response after Call 2.`);
  return { success: true, order: normalizeOrderForClient(order) };
}


