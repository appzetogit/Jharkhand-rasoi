import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { InsufficientBalanceError } from '../../../../core/payments/transaction.service.js';
import { creditWallet, debitWallet } from '../../../../core/payments/wallet.service.js';
import { fromPaise, toPaise } from '../../../../utils/money.js';
import { FoodReferralSettings } from '../../admin/models/referralSettings.model.js';
import { FoodUserWallet } from '../models/userWallet.model.js';

/**
 * Referral money on orders.
 *
 * Admin sets referralMaxUsagePercent: how much of ONE order may be paid with referral money
 * (10% -> a ₹500 order can use up to ₹50). While it is above 0, referral money can only be spent
 * this way; 0 means no limit and referral money behaves like any other wallet money.
 *
 * It is taken off the amount to pay (pricing.total) and recorded as pricing.referralUsed, so it works
 * with every payment method. The restaurant's share does not change: the platform funds it.
 */

/** Something must always be left to pay, so every payment method keeps working. */
const MIN_PAYABLE_RUPEES = 1;

export async function getReferralUsagePercent() {
    const settings = await FoodReferralSettings.findOne({ isActive: true })
        .sort({ createdAt: -1 })
        .select('referralMaxUsagePercent')
        .lean();
    return Math.min(100, Math.max(0, Number(settings?.referralMaxUsagePercent) || 0));
}

/** Most referral money (whole rupees) one order can use. */
export function computeReferralUsable({ orderTotal, percent, balance }) {
    const totalPaise = toPaise(orderTotal);
    const capPaise = Math.floor((totalPaise * (Number(percent) || 0)) / 100);
    const usablePaise = Math.min(capPaise, toPaise(balance), totalPaise - MIN_PAYABLE_RUPEES * 100);
    return Math.max(0, Math.floor(usablePaise / 100));
}

/** What this user could use on an order of `orderTotal` (amount to pay before referral money). */
export async function getReferralQuote(userId, orderTotal) {
    const percent = await getReferralUsagePercent();
    if (!percent || !userId || !mongoose.Types.ObjectId.isValid(String(userId))) {
        return { maxUsagePercent: percent, balance: 0, usable: 0 };
    }
    const wallet = await FoodUserWallet.findOne({ userId: new mongoose.Types.ObjectId(String(userId)) })
        .select('referralBalancePaise')
        .lean();
    const balance = fromPaise(wallet?.referralBalancePaise);
    return { maxUsagePercent: percent, balance, usable: computeReferralUsable({ orderTotal, percent, balance }) };
}

/**
 * Check the referral amount the customer asked to use. Never trusts the app: the limit and the
 * balance are read here. Rejects (rather than silently charging more) when it is no longer allowed.
 */
export async function resolveReferralForOrder(userId, orderTotal, requested) {
    const amount = Number(requested) || 0;
    if (amount <= 0) return 0;
    if (!Number.isInteger(amount)) throw new ValidationError('Referral amount must be in whole rupees');
    const quote = await getReferralQuote(userId, orderTotal);
    if (amount > quote.usable) {
        throw new ValidationError(
            quote.usable > 0
                ? `You can use up to ₹${quote.usable} of referral money on this order. Please review your cart and try again.`
                : 'Referral money cannot be used on this order. Please review your cart and try again.'
        );
    }
    return amount;
}

/** Take the referral money for an order. One debit per order; joins the order's database transaction. */
export async function useReferralForOrder(userId, orderId, amount, label, { session = null } = {}) {
    try {
        await debitWallet({
            entityId: String(userId),
            amount,
            description: `Referral money used on order #${label}`,
            category: 'referral_used',
            orderId: String(orderId),
            idempotencyKey: `referral_used:${orderId}`,
            session
        });
    } catch (err) {
        if (err instanceof InsufficientBalanceError) {
            throw new ValidationError('Your referral balance has changed. Please review your cart and try again.');
        }
        throw err;
    }
}

/** Give back the referral money of a cancelled order. Safe to call any number of times. */
export async function restoreReferralForOrder(order) {
    const amount = Number(order?.pricing?.referralUsed) || 0;
    if (amount <= 0 || !order.userId) return { restored: 0 };
    const result = await creditWallet({
        entityId: String(order.userId?._id || order.userId),
        amount,
        description: `Referral money returned for cancelled order #${order.order_id || String(order._id).slice(-6).toUpperCase()}`,
        category: 'referral_refund',
        orderId: String(order._id),
        idempotencyKey: `referral_refund:${order._id}`
    });
    return { restored: amount, duplicate: Boolean(result.duplicate) };
}
