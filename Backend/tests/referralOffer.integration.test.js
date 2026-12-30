/**
 * Integration tests: franchise rider offers (accept popup, no auto-accept) and the referral-money
 * limit per order. In-memory MongoDB only; every value in Backend/.env is blanked and fetch is
 * disabled first, so nothing here can reach a real service.
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import mongoose from 'mongoose';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const key = line.match(/^\s*([A-Za-z0-9_]+)\s*=/)?.[1];
        if (key) process.env[key] = '';
    }
}
Object.assign(process.env, { NODE_ENV: 'test', JWT_ACCESS_SECRET: 'test', JWT_REFRESH_SECRET: 'test' });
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

let M, orders, delivery, dedicated, offers, wallet, finance, reconciliation, validators, adminValidators;
const oid = () => new mongoose.Types.ObjectId();

before(async () => {
    if (!replSet) return;
    await mongoose.connect(replSet.getUri(), { dbName: 'referral_offer_test' });
    assert.match(String(mongoose.connection.host), /127\.0\.0\.1|localhost/);
    const { config } = await import('../src/config/env.js');
    config.mongodbUri = replSet.getUri();
    const food = '../src/modules/food';
    orders = await import(`${food}/orders/services/order.service.js`);
    delivery = await import(`${food}/orders/services/order-delivery.service.js`);
    offers = await import(`${food}/orders/services/franchiseOffer.service.js`);
    finance = await import(`${food}/orders/services/finance.service.js`);
    dedicated = await import(`${food}/restaurant/services/dedicatedDelivery.service.js`);
    wallet = await import(`${food}/user/services/userWallet.service.js`);
    validators = await import(`${food}/orders/validators/order.validator.js`);
    adminValidators = await import(`${food}/admin/validators/referralSettings.validator.js`);
    reconciliation = await import('../src/core/payments/reconciliation.service.js');
    M = {
        ...(await import(`${food}/orders/models/order.model.js`)),
        ...(await import(`${food}/orders/models/foodTransaction.model.js`)),
        ...(await import(`${food}/admin/models/food.model.js`)),
        ...(await import(`${food}/admin/models/feeSettings.model.js`)),
        ...(await import(`${food}/admin/models/referralSettings.model.js`)),
        ...(await import(`${food}/restaurant/models/restaurant.model.js`)),
        ...(await import(`${food}/delivery/models/deliveryPartner.model.js`)),
        ...(await import('../src/core/users/user.model.js'))
    };
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});

after(async () => {
    if (!replSet) return;
    await mongoose.disconnect();
    await replSet.stop();
});

let id;
beforeEach(async () => {
    if (!replSet) return;
    await Promise.all(Object.values(mongoose.models).map((m) => m.deleteMany({})));
    id = { user: oid(), restaurant: oid(), dish: oid(), riderA: oid(), riderB: oid(), offline: oid() };
    await M.FoodUser.collection.insertOne({ _id: id.user, name: 'Asha', phone: '9000000000' });
    await M.FoodRestaurant.collection.insertOne({
        _id: id.restaurant, restaurantName: 'Outlet', status: 'approved', city: 'Ranchi', restaurantType: 'franchise',
        deliverySettings: { franchiseOwnDelivery: true }, location: { type: 'Point', coordinates: [85.31, 23.34] }
    });
    const rider = (_id, name, phone, availabilityStatus) => ({ _id, name, phone, availabilityStatus, status: 'approved', restaurantId: id.restaurant });
    await M.FoodDeliveryPartner.collection.insertMany([
        rider(id.riderA, 'A', '9000000001', 'online'), rider(id.riderB, 'B', '9000000002', 'online'), rider(id.offline, 'C', '9000000003', 'offline')
    ]);
    await M.FoodFeeSettings.create({ isActive: true, deliveryFee: 0, packagingFee: 0, platformFee: 0, gstRate: 0 });
    await M.FoodItem.create({ _id: id.dish, restaurantId: id.restaurant, name: 'Thali', price: 500, foodType: 'Veg' });
});

const items = () => [{ itemId: String(id.dish), name: 'Thali', price: 500, quantity: 1 }];
const setLimit = (referralMaxUsagePercent) => M.FoodReferralSettings.create({ isActive: true, referralRewardUser: 50, referralLimitUser: 10, referralMaxUsagePercent });
const getOrder = (orderId) => M.FoodOrder.findById(orderId).lean();
const w = () => wallet.getUserWallet(String(id.user));
const quote = async (useReferral = true) =>
    (await orders.calculateOrder(String(id.user), { restaurantId: String(id.restaurant), items: items(), paymentMethod: 'cash', useReferral })).pricing;
const place = (referralUsed, paymentMethod = 'cash', extra = {}) =>
    orders.createOrder(String(id.user), {
        restaurantId: String(id.restaurant), items: items(), paymentMethod,
        address: { street: 'Main road', city: 'Ranchi', state: 'Jharkhand', phone: '9000000000', location: { type: 'Point', coordinates: [85.32, 23.35] } },
        pricing: { subtotal: 500, total: 500 - referralUsed, referralUsed, ...extra }
    }).then((r) => r.order);

// ------------------------------------------------------------- referral money ----------

test('referral: 10% of a 500 order lets the customer use 50, and the cart quotes it', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 200, { referralLogId: 'a' });
    const p = await quote();
    assert.deepEqual(p.referral, { maxUsagePercent: 10, balance: 200, usable: 50 });
    assert.equal(p.referralUsed, 50);
    assert.equal(p.total, 450);
    assert.equal((await quote(false)).total, 500, 'nothing is taken off unless the customer asks');
});

test('referral: used on a COD order, taken from the wallet once and off the cash to collect', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 200, { referralLogId: 'a' });
    const o = await getOrder((await place(50))._id);
    assert.equal(o.pricing.referralUsed, 50);
    assert.equal(o.pricing.total, 450);
    assert.equal(o.payment.amountDue, 450);
    const t = await M.FoodTransaction.findOne({ orderId: o._id }).lean();
    assert.equal(t.amounts.totalCustomerPaid, 450);
    assert.equal(t.pricing.referralUsed, 50);
    const plain = await M.FoodTransaction.findOne({ orderId: (await place(0))._id }).lean();
    assert.ok(t.amounts.restaurantShare >= plain.amounts.restaurantShare, 'the outlet earns no less than without referral money');
    const after = await w();
    assert.equal(after.balance, 150);
    assert.equal(after.referralBalance, 150);
    assert.equal(after.referralEarnings, 200, 'lifetime earnings do not go down');
});

test('referral: more than the limit, more than the balance, or a faked total is refused', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 30, { referralLogId: 'a' });
    await assert.rejects(place(51), /up to ₹30/);
    await assert.rejects(place(31), /up to ₹30/);
    await assert.rejects(place(1.5), /whole rupees/);
    await wallet.creditReferralReward(id.user, 1000, { referralLogId: 'b' });
    await assert.rejects(place(400, 'cash', { total: 9000 }), /up to ₹50/);
    assert.equal(await M.FoodOrder.countDocuments({}), 0, 'a refused order leaves nothing behind');
    assert.equal((await w()).balance, 1030);
});

test('referral: with a limit set, paying by wallet cannot spend referral money', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 400, { referralLogId: 'a' });
    await wallet.topupUserWalletByAdmin(id.user, 449, oid());
    assert.equal((await w()).spendableBalance, 449);
    await assert.rejects(place(50, 'wallet'), /Insufficient wallet balance/);
    let now = await w();
    assert.equal(now.balance, 849, 'the referral debit is rolled back with the order');
    assert.equal(now.referralBalance, 400);
    await wallet.topupUserWalletByAdmin(id.user, 1, oid());
    await place(50, 'wallet');
    now = await w();
    assert.equal(now.balance, 350);
    assert.equal(now.referralBalance, 350);
    assert.equal(now.spendableBalance, 0);
});

test('referral: 0% keeps the old behaviour (ordinary wallet money, nothing to apply)', opts, async () => {
    await setLimit(0);
    await wallet.creditReferralReward(id.user, 600, { referralLogId: 'a' });
    assert.equal((await quote()).referralUsed, 0);
    await assert.rejects(place(10), /cannot be used/);
    await place(0, 'wallet');
    const now = await w();
    assert.equal(now.balance, 100);
    assert.equal(now.referralBalance, 100, 'the referral part never exceeds the balance');
});

test('referral: two orders at once cannot spend the same money', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 50, { referralLogId: 'a' });
    const settled = await Promise.allSettled([place(50), place(50)]);
    assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await w()).referralBalance, 0);
    assert.equal(await M.FoodOrder.countDocuments({}), 1);
});

test('referral: a cancelled order returns the money exactly once', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 50, { referralLogId: 'a' });
    const placed = await place(50);
    await finance.settleCancellation(placed._id);
    assert.equal((await w()).referralBalance, 0, 'an order that is not cancelled keeps it');
    await orders.cancelOrder(String(placed._id), String(id.user), 'changed my mind');
    await Promise.all([finance.settleCancellation(placed._id), finance.settleCancellation(placed._id)]);
    const now = await w();
    assert.equal(now.balance, 50);
    assert.equal(now.referralBalance, 50);
    assert.equal(now.referralEarnings, 50);
    assert.equal((await reconciliation.reconcileWallets({ entityType: 'user' })).mismatched, 0);
});

test('referral: an abandoned online payment returns it, and reconciliation repairs a missed return', opts, async () => {
    await setLimit(10);
    await wallet.creditReferralReward(id.user, 100, { referralLogId: 'a' });
    const one = await place(50, 'razorpay');
    await M.FoodOrder.collection.updateOne({ _id: one._id }, { $set: { createdAt: new Date(Date.now() - 20 * 60 * 1000) } });
    await orders.recoverStuckOrders();
    assert.equal((await getOrder(one._id)).orderStatus, 'cancelled_by_user');
    assert.equal((await w()).referralBalance, 100);

    const two = await place(50);
    await M.FoodOrder.updateOne({ _id: two._id }, { $set: { orderStatus: 'cancelled_by_admin' } });
    const missed = (await reconciliation.reconcileOrders()).issues.find((i) => i.type === 'referral_not_returned');
    assert.equal(missed?.orderId, String(two._id));
    await reconciliation.repairOrder(two._id);
    assert.equal((await w()).referralBalance, 100);
    assert.equal((await reconciliation.reconcileOrders()).counts.referral_not_returned, undefined);
});

test('referral: the admin setting only accepts 0 to 100', opts, () => {
    const v = adminValidators.validateReferralSettingsUpsertDto;
    assert.equal(v({ referralMaxUsagePercent: '10' }).referralMaxUsagePercent, 10);
    for (const bad of [-1, 101, 'abc']) assert.throws(() => v({ referralMaxUsagePercent: bad }));
    assert.equal(validators.validateCalculateOrderDto({ items: items(), useReferral: true }).useReferral, true);
});

// ------------------------------------------------------------- franchise offers ----------

const franchiseOrder = async () => {
    const o = await place(0);
    await M.FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'preparing' } });
    assert.equal((await getOrder(o._id)).dispatch.mode, 'franchise_own');
    return String(o._id);
};
const assign = (orderId, rider) => dedicated.assignOwnRiderToOrder(String(id.restaurant), orderId, String(rider));

test('offer: assigning rings the rider and waits; accepting makes it their trip', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    let o = await getOrder(orderId);
    assert.equal(o.dispatch.status, 'assigned');
    assert.equal(o.dispatch.acceptedAt, undefined);

    const state = await orders.resyncState(String(id.riderA), 'DELIVERY_PARTNER');
    assert.equal(state.activeOrder, null, 'not a trip yet');
    assert.equal(state.pendingOffers.length, 1, 'the popup comes back after a reconnect');
    assert.ok(state.pendingOffers[0].offerSecondsLeft > 50);
    const listed = await delivery.listOrdersAvailableDelivery(String(id.riderA), {});
    assert.equal(listed.docs.length, 1);
    assert.ok(listed.docs[0].offerSecondsLeft > 50);

    const customer = await orders.getOrderById(orderId, { userId: String(id.user) });
    assert.equal(customer.deliveryPartner, null, 'the customer sees no rider before they accept');

    await assert.rejects(delivery.acceptOrderDelivery(orderId, String(id.riderB)), 'nobody else can accept it');
    await delivery.acceptOrderDelivery(orderId, String(id.riderA));
    o = await getOrder(orderId);
    assert.equal(o.dispatch.status, 'accepted');
    assert.ok(o.dispatch.acceptedAt);
    assert.equal(await offers.releaseFranchiseOffer(orderId, id.riderA, { outcome: 'timeout' }), false, 'a late timeout cannot undo an accept');
});

test('offer: rejecting frees the order and it can be offered again', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    await delivery.passOrderOfferDelivery(orderId, String(id.riderA));
    let o = await getOrder(orderId);
    assert.equal(o.dispatch.status, 'unassigned');
    assert.equal(o.dispatch.deliveryPartnerId, null);
    await assert.rejects(delivery.acceptOrderDelivery(orderId, String(id.riderA)));
    await assign(orderId, id.riderA);
    await delivery.acceptOrderDelivery(orderId, String(id.riderA));
    assert.equal((await getOrder(orderId)).dispatch.status, 'accepted');
});

test('offer: no answer releases it; an old timer never ends a newer offer', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    const first = (await getOrder(orderId)).dispatch.assignedAt;
    await dedicated.unassignOwnRiderFromOrder(String(id.restaurant), orderId);
    await new Promise((r) => setTimeout(r, 5));
    await assign(orderId, id.riderA);
    assert.equal(await offers.releaseFranchiseOffer(orderId, id.riderA, { outcome: 'timeout', assignedAt: first }), false);
    const second = (await getOrder(orderId)).dispatch.assignedAt;
    assert.equal(await offers.releaseFranchiseOffer(orderId, id.riderA, { outcome: 'timeout', assignedAt: second.getTime() }), true);
    assert.equal((await getOrder(orderId)).dispatch.status, 'unassigned');
});

test('offer: the watchdog releases an offer whose timer was lost', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    await M.FoodOrder.updateOne({ _id: orderId }, { $set: { 'dispatch.assignedAt': new Date(Date.now() - 5 * 60 * 1000) } });
    await orders.recoverStuckOrders();
    assert.equal((await getOrder(orderId)).dispatch.status, 'unassigned');
});

test('offer: an offline rider cannot be assigned; changing rider moves the offer', opts, async () => {
    const orderId = await franchiseOrder();
    await assert.rejects(assign(orderId, id.offline), /offline/);
    await assign(orderId, id.riderA);
    await assign(orderId, id.riderB);
    await assert.rejects(delivery.acceptOrderDelivery(orderId, String(id.riderA)));
    await delivery.acceptOrderDelivery(orderId, String(id.riderB));
    assert.equal(String((await getOrder(orderId)).dispatch.deliveryPartnerId), String(id.riderB));
});

test('offer: admin marking the food ready keeps the rider\'s pending offer', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    await orders.updateOrderStatusAdmin(orderId, String(oid()), 'ready_for_pickup');
    await delivery.acceptOrderDelivery(orderId, String(id.riderA));
    assert.equal((await getOrder(orderId)).dispatch.status, 'accepted');
});

test('resync: an order cancelled by admin is never the active trip', opts, async () => {
    const orderId = await franchiseOrder();
    await assign(orderId, id.riderA);
    await delivery.acceptOrderDelivery(orderId, String(id.riderA));
    assert.equal(String((await orders.resyncState(String(id.riderA), 'DELIVERY_PARTNER')).activeOrder._id), orderId);
    await orders.updateOrderStatusAdmin(orderId, String(oid()), 'cancelled_by_admin');
    assert.equal((await orders.resyncState(String(id.riderA), 'DELIVERY_PARTNER')).activeOrder, null);
});
