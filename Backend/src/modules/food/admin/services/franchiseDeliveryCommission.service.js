import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { FoodFeeSettings } from '../models/feeSettings.model.js';
import { FoodFranchiseDeliveryCommission } from '../models/franchiseDeliveryCommission.model.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';

/**
 * Commission admin takes from the delivery fee on franchise own-delivery orders.
 * Global default lives on FoodFeeSettings; a per-franchise row overrides it.
 * Only new orders are affected: the amount is fixed on the order when it is placed.
 */

const DEFAULT_COMMISSION = { type: 'percentage', value: 0 };

export function normalizeCommission(input) {
    const type = input?.type === 'amount' ? 'amount' : 'percentage';
    const value = Number(input?.value);
    if (!Number.isFinite(value) || value < 0) throw new ValidationError('Commission must be 0 or more');
    if (type === 'percentage' && value > 100) throw new ValidationError('Percentage must be between 0 and 100');
    return { type, value };
}

async function getActiveFeeSettings() {
    return FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 });
}

/** Global default, every franchise outlet, and which of them have their own rule. */
export async function getFranchiseDeliveryCommissions() {
    const [settings, franchises, rules] = await Promise.all([
        getActiveFeeSettings().lean(),
        FoodRestaurant.find({ restaurantType: 'franchise' })
            .select('restaurantName ownerName status deliverySettings.franchiseOwnDelivery')
            .sort({ restaurantName: 1 })
            .lean(),
        FoodFranchiseDeliveryCommission.find({}).lean()
    ]);

    const global = settings?.globalFranchiseDeliveryCommission?.type
        ? { type: settings.globalFranchiseDeliveryCommission.type, value: Number(settings.globalFranchiseDeliveryCommission.value) || 0 }
        : DEFAULT_COMMISSION;
    const ruleByRestaurant = new Map(rules.map((r) => [String(r.restaurantId), r]));

    return {
        global,
        franchises: franchises.map((f) => {
            const rule = ruleByRestaurant.get(String(f._id));
            return {
                restaurantId: String(f._id),
                name: f.restaurantName || '',
                ownerName: f.ownerName || '',
                status: f.status || '',
                ownDeliveryOn: f.deliverySettings?.franchiseOwnDelivery === true,
                custom: rule ? { type: rule.commission?.type || 'percentage', value: Number(rule.commission?.value) || 0 } : null,
                notes: rule?.notes || ''
            };
        })
    };
}

export async function updateGlobalFranchiseDeliveryCommission(body) {
    const commission = normalizeCommission(body);
    let settings = await getActiveFeeSettings();
    if (!settings) settings = new FoodFeeSettings();
    settings.globalFranchiseDeliveryCommission = commission;
    await settings.save();
    return { global: commission };
}

async function assertFranchise(restaurantId) {
    if (!mongoose.Types.ObjectId.isValid(restaurantId)) throw new ValidationError('Invalid restaurant id');
    const restaurant = await FoodRestaurant.findById(restaurantId).select('restaurantType').lean();
    if (!restaurant) throw new ValidationError('Restaurant not found');
    if (restaurant.restaurantType !== 'franchise') throw new ValidationError('Delivery commission can only be set for franchise outlets');
}

export async function setFranchiseDeliveryCommission(restaurantId, body) {
    await assertFranchise(restaurantId);
    const commission = normalizeCommission(body);
    const notes = body?.notes != null ? String(body.notes).trim().slice(0, 500) : '';
    const doc = await FoodFranchiseDeliveryCommission.findOneAndUpdate(
        { restaurantId },
        { $set: { commission, notes } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    return { restaurantId: String(doc.restaurantId), custom: doc.commission, notes: doc.notes || '' };
}

/** Remove the franchise's own rule so it falls back to the global default. */
export async function resetFranchiseDeliveryCommission(restaurantId) {
    if (!mongoose.Types.ObjectId.isValid(restaurantId)) throw new ValidationError('Invalid restaurant id');
    await FoodFranchiseDeliveryCommission.deleteOne({ restaurantId });
    return { restaurantId, custom: null };
}
