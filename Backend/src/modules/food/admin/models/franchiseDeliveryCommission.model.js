import mongoose from 'mongoose';

/**
 * Per-franchise commission admin takes from the delivery fee on franchise own-delivery orders.
 * A franchise without a row here uses the global default on FoodFeeSettings.globalFranchiseDeliveryCommission.
 */
const franchiseDeliveryCommissionSchema = new mongoose.Schema(
    {
        restaurantId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodRestaurant',
            required: true,
            unique: true,
            index: true
        },
        commission: {
            type: {
                type: String,
                enum: ['percentage', 'amount'],
                default: 'percentage'
            },
            value: { type: Number, default: 0, min: 0 }
        },
        notes: { type: String, trim: true, default: '' }
    },
    { collection: 'payment_franchise_delivery_commissions', timestamps: true }
);

export const FoodFranchiseDeliveryCommission = mongoose.model('FoodFranchiseDeliveryCommission', franchiseDeliveryCommissionSchema);
