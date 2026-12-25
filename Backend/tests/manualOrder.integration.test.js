/**
 * Integration tests for staff-entered orders (admin phone orders, restaurant outside orders).
 * In-memory MongoDB only. Every value in Backend/.env is blanked and fetch is disabled first, so
 * nothing here can reach the real database, Redis, Firebase, Google or Razorpay.
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import mongoose from 'mongoose';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const key = line.match(/^\s*([A-Za-z0-9_]+)\s*=/)?.[1];
        if (key) process.env[key] = '';
    }
}
Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_ACCESS_SECRET: 'test',
    JWT_REFRESH_SECRET: 'test',
    RAZORPAY_KEY_ID: 'rzp_live_fake',
    RAZORPAY_KEY_SECRET: 'fake',
    RAZORPAY_MODE: 'live'
});
globalThis.fetch = async () => { throw new Error('network disabled in tests'); };

let replSet = null;
let skipReason = '';
try {
    const { MongoMemoryReplSet } = await import('mongodb-memory-server');
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
} catch {
    skipReason = 'mongodb-memory-server is not installed';
}
const opts = { skip: skipReason || false };

let manual;
let orderService;
let config;
let M;
const razorpay = { payments: [], closed: [], createError: null };

before(async () => {
    if (!replSet) return;
    await mongoose.connect(replSet.getUri(), { dbName: 'manual_order_test' });
    assert.match(String(mongoose.connection.host), /127\.0\.0\.1|localhost/);
    ({ config } = await import('../src/config/env.js'));
    config.mongodbUri = replSet.getUri();

    // Fake Razorpay HTTP layer
    const API = createRequire(import.meta.url)('razorpay/dist/api');
    API.prototype.post = async ({ url }) => {
        if (/orders$/.test(url)) return { id: `order_${Math.random()}`, amount: 1, currency: 'INR' };
        if (/close$/.test(url)) { razorpay.closed.push(url); return {}; }
        if (/refund/.test(url)) return { id: 'rfnd_1', status: 'processed' };
        if (razorpay.createError) throw razorpay.createError;
        return { id: 'qr_live_1', image_url: 'https://rzp.io/i/qr', status: 'active' };
    };
    API.prototype.get = async () => ({ items: razorpay.payments });

    manual = await import('../src/modules/food/orders/services/manualOrder.service.js');
    orderService = await import('../src/modules/food/orders/services/order.service.js');
    M = {
        ...(await import('../src/modules/food/orders/models/order.model.js')),
        ...(await import('../src/modules/food/orders/models/foodTransaction.model.js')),
        ...(await import('../src/modules/food/admin/models/food.model.js')),
        ...(await import('../src/modules/food/admin/models/feeSettings.model.js')),
        ...(await import('../src/modules/food/restaurant/models/foodCombo.model.js')),
        ...(await import('../src/modules/food/restaurant/models/restaurant.model.js')),
        ...(await import('../src/core/users/user.model.js'))
    };
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});

after(async () => {
    if (!replSet) return;
    await mongoose.disconnect();
    await replSet.stop();
});

let ids;
beforeEach(async () => {
    if (!replSet) return;
    await Promise.all(Object.values(mongoose.models).map((m) => m.deleteMany({})));
    Object.assign(razorpay, { payments: [], closed: [], createError: null });
    const oid = () => new mongoose.Types.ObjectId();
    ids = { restaurant: oid(), other: oid(), plain: oid(), pizza: oid(), small: oid(), large: oid(), combo: oid() };
    for (const _id of [ids.restaurant, ids.other]) {
        await M.FoodRestaurant.collection.insertOne({
            _id, restaurantName: `R ${_id}`, status: 'approved', city: 'Ranchi',
            location: { type: 'Point', coordinates: [85.31, 23.34] }
        });
    }
    await M.FoodFeeSettings.create({ isActive: true, deliveryFee: 30, packagingFee: 10, platformFee: 5, gstRate: 5 });
    await M.FoodItem.create([
        { _id: ids.plain, restaurantId: ids.restaurant, name: 'Dal', price: 100, codPrice: 120, prepaidPrice: 90, foodType: 'Veg' },
        {
            _id: ids.pizza, restaurantId: ids.restaurant, name: 'Pizza', price: 200,
            variants: [{ _id: ids.small, name: 'Small', price: 200 }, { _id: ids.large, name: 'Large', price: 350 }]
        }
    ]);
    const payload = {
        name: 'Duo', comboPrice: 250, originalPrice: 300,
        items: [
            { foodId: ids.plain, name: 'Dal', quantity: 1, unitPrice: 100, foodType: 'Veg' },
            { foodId: ids.pizza, name: 'Pizza', variantName: 'Small', quantity: 1, unitPrice: 200 }
        ]
    };
    await M.FoodCombo.create({ _id: ids.combo, restaurantId: ids.restaurant, draft: payload, published: payload, approvalStatus: 'approved' });
});

const address = { street: 'Main Road', location: { type: 'Point', coordinates: [85.32, 23.35] } };
const form = (extra = {}) => ({
    customerName: 'Asha', customerPhone: '9876543210', address, paymentMethod: 'cash',
    items: [{ itemId: String(ids.plain), quantity: 2 }], ...extra
});
const place = (body, placedBy = 'admin') =>
    manual.createManualOrder(body, { restaurantId: String(ids.restaurant), placedBy });
const load = (o) => M.FoodOrder.findById(o._id).lean();
const pay = (amount) => ({ id: `pay_${Math.random()}`, status: 'captured', amount: Math.round(amount * 100) });

test('menu lists variants and combos with both prices', opts, async () => {
    const menu = await manual.getManualOrderMenu(String(ids.restaurant));
    assert.deepEqual(menu.items.map((i) => [i.name, i.variants.length]), [['Dal', 0], ['Pizza', 2]]);
    assert.equal(menu.items[0].codPrice, 120);
    assert.equal(menu.items[0].prepaidPrice, 90);
    assert.equal(menu.combos[0].codPrice, 250);
});

test('COD phone order uses catalog prices and includes delivery fee and tax', opts, async () => {
    const items = [
        { itemId: String(ids.plain), quantity: 2, price: 1 },
        { itemId: String(ids.pizza), variantId: String(ids.large), quantity: 1, price: 1 },
        { itemId: String(ids.combo), isCombo: true, quantity: 1, price: 1 }
    ];
    const preview = await manual.calculateManualOrder({ restaurantId: String(ids.restaurant), items, address, paymentMethod: 'cash' });
    assert.equal(preview.subtotal, 240 + 350 + 250);
    assert.equal(preview.total, 840 + 30 + 10 + 5 + 42);

    const saved = await load((await place(form({ items }))).order);
    assert.equal(saved.pricing.total, preview.total);
    assert.equal(saved.payment.method, 'cash');
    assert.equal(saved.payment.amountDue, preview.total);
    assert.equal(saved.orderStatus, 'created');
    assert.equal(saved.items[1].variantName, 'Large');
    assert.deepEqual(saved.items[2].comboItems.map((c) => c.name), ['Dal', 'Pizza']);
});

test('rejects a missing variant, another restaurant\'s dish and a bad quantity', opts, async () => {
    await assert.rejects(place(form({ items: [{ itemId: String(ids.pizza), quantity: 1 }] })), /choose a variant/i);
    await assert.rejects(
        manual.createManualOrder(form(), { restaurantId: String(ids.other), placedBy: 'restaurant' }), /no longer available/i);
    await assert.rejects(place(form({ items: [{ itemId: String(ids.plain), quantity: -1 }] })), /quantity/i);
    assert.equal(await M.FoodOrder.countDocuments(), 0);
});

test('restaurant outside order is accepted straight away', opts, async () => {
    const saved = await load((await place(form(), 'restaurant')).order);
    assert.equal(saved.orderStatus, 'preparing');
    assert.equal(saved.placedBy, 'restaurant');
});

test('prepaid order is hidden until the QR is paid, then released once', opts, async () => {
    const { order, qr } = await place(form({ paymentMethod: 'qr' }), 'restaurant');
    assert.equal(qr.imageUrl, 'https://rzp.io/i/qr');
    assert.equal(order.pricing.subtotal, 180); // prepaid price
    const scope = { restaurantId: String(ids.restaurant) };
    const visible = async () => (await orderService.listOrdersRestaurant(String(ids.restaurant), {})).orders.length;

    assert.equal((await manual.getManualOrderPaymentStatus(String(order._id), scope)).status, 'pending');
    assert.equal(await visible(), 0);

    razorpay.payments = [pay(order.pricing.total - 1)];
    assert.equal((await manual.getManualOrderPaymentStatus(String(order._id), scope)).status, 'pending');

    razorpay.payments = [pay(order.pricing.total)];
    const polls = await Promise.all([1, 2, 3].map(() => manual.getManualOrderPaymentStatus(String(order._id), scope)));
    assert.ok(polls.some((p) => p.status === 'paid'));
    const saved = await load(order);
    assert.equal(saved.payment.status, 'paid');
    assert.equal(saved.orderStatus, 'preparing');
    assert.equal(await visible(), 1);
    const tx = await M.FoodTransaction.findOne({ orderId: order._id }).lean();
    assert.equal(tx.status, 'captured');
    assert.equal(tx.history.filter((h) => h.kind === 'captured').length, 1);
});

test('payment status is scoped to the restaurant that added the order', opts, async () => {
    const { order } = await place(form({ paymentMethod: 'qr' }), 'restaurant');
    await assert.rejects(
        manual.getManualOrderPaymentStatus(String(order._id), { restaurantId: String(ids.other) }), /not found/i);
    await assert.rejects(
        manual.cancelManualOrderPayment(String(order._id), { restaurantId: String(ids.other) }), /not found/i);
});

test('closing an unpaid QR cancels the order; a paid one is kept', opts, async () => {
    const first = (await place(form({ paymentMethod: 'qr' }))).order;
    assert.equal((await manual.cancelManualOrderPayment(String(first._id))).status, 'cancelled');
    assert.equal((await load(first)).orderStatus, 'cancelled_by_admin');
    assert.equal(razorpay.closed.length, 1);

    const second = (await place(form({ paymentMethod: 'qr' }))).order;
    razorpay.payments = [pay(second.pricing.total)];
    assert.equal((await manual.cancelManualOrderPayment(String(second._id))).status, 'paid');
    assert.equal((await load(second)).orderStatus, 'created');
});

test('no order is left open when the QR cannot be created', opts, async () => {
    razorpay.createError = { error: { description: 'QR not enabled' } };
    await assert.rejects(place(form({ paymentMethod: 'qr' })), /Could not create the payment QR/);
    assert.equal(await M.FoodOrder.countDocuments({ orderStatus: 'created' }), 0);
});

test('watchdog keeps a live QR, cancels an expired one and picks up missed payments', opts, async () => {
    const old = new Date(Date.now() - 20 * 60 * 1000);
    const live = (await place(form({ paymentMethod: 'qr' }))).order;
    await M.FoodOrder.collection.updateOne({ _id: live._id }, { $set: { createdAt: old } });
    await orderService.recoverStuckOrders();
    assert.equal((await load(live)).orderStatus, 'created');

    await M.FoodOrder.updateOne({ _id: live._id }, { $set: { 'payment.qr.expiresAt': old } });
    await orderService.recoverStuckOrders();
    assert.equal((await load(live)).orderStatus, 'cancelled_by_user');

    const missed = (await place(form({ paymentMethod: 'qr' }))).order;
    razorpay.payments = [pay(missed.pricing.total)];
    await orderService.recoverStuckOrders();
    assert.equal((await load(missed)).payment.status, 'paid');
});

test('a restaurant only sees customers from its own orders', opts, async () => {
    await place(form());
    const mine = await manual.lookupManualOrderCustomer('9876543210', { restaurantId: String(ids.restaurant) });
    assert.equal(mine.customer.name, 'Asha');
    assert.equal(mine.customer.recentAddresses.length, 1);
    const other = await manual.lookupManualOrderCustomer('9876543210', { restaurantId: String(ids.other) });
    assert.deepEqual(other, { exists: false });
});

test('Razorpay qr_code.credited webhook releases a prepaid order', opts, async () => {
    const { createHmac } = await import('node:crypto');
    const { handleRazorpayWebhook } = await import('../src/core/payments/controllers/razorpayWebhook.controller.js');
    config.razorpayWebhookSecret = 'whsec';
    const { order } = await place(form({ paymentMethod: 'qr' }), 'restaurant');
    const body = {
        event: 'qr_code.credited',
        payload: { payment: { entity: { ...pay(order.pricing.total), notes: [] } }, qr_code: { entity: { id: 'qr_live_1' } } }
    };
    const rawBody = Buffer.from(JSON.stringify(body));
    const signature = createHmac('sha256', 'whsec').update(rawBody).digest('hex');
    const res = { status(code) { this.code = code; return this; }, json() { return this; }, send() { return this; } };
    await handleRazorpayWebhook({ headers: { 'x-razorpay-signature': signature }, rawBody, body }, res);
    assert.equal(res.code, 200);
    const saved = await load(order);
    assert.equal(saved.payment.status, 'paid');
    assert.equal(saved.orderStatus, 'preparing');
});
