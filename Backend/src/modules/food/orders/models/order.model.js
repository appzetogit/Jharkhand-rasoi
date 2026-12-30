import mongoose from 'mongoose';

const orderItemAddonSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        price: { type: Number, required: true, min: 0 }
    },
    { _id: false }
);

// A dish inside a combo line, so the kitchen and the customer can see what the combo contains.
const orderComboItemSchema = new mongoose.Schema(
    {
        foodId: { type: String, trim: true, default: '' },
        name: { type: String, required: true, trim: true },
        variantName: { type: String, trim: true, default: '' },
        quantity: { type: Number, min: 1, default: 1 },
        foodType: { type: String, trim: true, default: '' }
    },
    { _id: false }
);

const orderItemSchema = new mongoose.Schema(
    {
        itemId: { type: String, required: true, trim: true },
        name: { type: String, required: true, trim: true },
        variantId: { type: String, trim: true, default: '' },
        variantName: { type: String, trim: true, default: '' },
        variantPrice: { type: Number, min: 0, default: 0 },
        price: { type: Number, required: true, min: 0 },
        originalPrice: { type: Number, min: 0, default: null },
        codPrice: { type: Number, min: 0, default: null },
        prepaidPrice: { type: Number, min: 0, default: null },
        quantity: { type: Number, required: true, min: 1 },
        isVeg: { type: Boolean, default: true },
        image: { type: String, default: '' },
        notes: { type: String, default: '' },
        addons: { type: [orderItemAddonSchema], default: [] },
        isCombo: { type: Boolean, default: false },
        comboId: { type: String, trim: true, default: '' },
        comboItems: { type: [orderComboItemSchema], default: [] }
    },
    { _id: false }
);

const deliveryAddressSchema = new mongoose.Schema(
    {
        label: { type: String, enum: ['Home', 'Office', 'Other'], default: 'Home' },
        name: { type: String, default: '', trim: true },
        fullName: { type: String, default: '', trim: true },
        street: { type: String, default: 'Selected Location', trim: true },
        additionalDetails: { type: String, default: '', trim: true },
        city: { type: String, default: 'Indore', trim: true },
        state: { type: String, default: 'Madhya Pradesh', trim: true },
        zipCode: { type: String, default: '', trim: true },
        phone: { type: String, default: '', trim: true },
        location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: { type: [Number], default: undefined }
        }
    },
    { _id: false }
);

const pricingSchema = new mongoose.Schema(
    {
        subtotal: { type: Number, required: true, min: 0 },
        tax: { type: Number, default: 0, min: 0 },
        packagingFee: { type: Number, default: 0, min: 0 },
        deliveryFee: { type: Number, default: 0, min: 0 },
        platformFee: { type: Number, default: 0, min: 0 },
        deliveryTip: { type: Number, default: 0, min: 0 },
        /** Who keeps the delivery fee: the franchise when its own riders deliver, else the platform. */
        deliveryFeeTo: { type: String, enum: ['platform', 'franchise'], default: 'platform' },
        /** Admin's cut of the delivery fee on franchise own-delivery orders. */
        franchiseDeliveryCommission: { type: Number, default: 0, min: 0 },
        restaurantCommission: { type: Number, default: 0, min: 0 },
        gstOnItem: { type: Number, default: 0, min: 0 },
        gstOnCommission: { type: Number, default: 0, min: 0 },
        paymentGatewayFee: { type: Number, default: 0, min: 0 },
        tcs: { type: Number, default: 0, min: 0 },
        discount: { type: Number, default: 0, min: 0 },
        /** Referral money used on this order. Already taken off `total`. */
        referralUsed: { type: Number, default: 0, min: 0 },
        total: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR' }
    },
    { _id: false }
);

const paymentSchema = new mongoose.Schema(
    {
        method: {
            type: String,
            enum: ['cash', 'razorpay', 'razorpay_qr', 'wallet', 'online'],
            required: true
        },
        status: {
            type: String,
            enum: [
                'cod_pending',
                'pending',
                'created',
                'authorized',
                'paid',
                'failed',
                'refunded',
                'pending_qr'
            ],
            default: 'cod_pending'
        },
        amountDue: { type: Number, min: 0 },
        razorpay: {
            orderId: { type: String },
            paymentId: { type: String },
            signature: { type: String }
        },
        qr: {
            qrId: { type: String },
            imageUrl: { type: String },
            amount: { type: Number, min: 0 },
            paymentLinkId: { type: String },
            shortUrl: { type: String },
            status: { type: String },
            expiresAt: { type: Date }
        },
        // ✅ NEW: Added refund object to track refund status without breaking existing flow
        refund: {
            status: { 
                type: String, 
                enum: ['none', 'pending', 'processed', 'failed'], 
                default: 'none' 
            },
            destination: {
                type: String,
                enum: ['source', 'wallet'],
                default: 'source'
            },
            amount: { type: Number, default: 0 },
            refundId: { type: String, default: '' },
            processedAt: { type: Date }
        }
    },
    { _id: false }
);

const dispatchSchema = new mongoose.Schema(
    {
        modeAtCreation: { type: String, enum: ['auto'], default: 'auto' },
        /**
         * Who delivers this order, fixed when the order is placed.
         * platform      = zone riders get offers, paid by admin.
         * franchise_own = the franchise assigns its own riders by hand; admin pays them nothing (tip only).
         */
        mode: { type: String, enum: ['platform', 'franchise_own'], default: 'platform' },
        status: {
            type: String,
            enum: ['unassigned', 'assigned', 'accepted', 'rejected', 'cancelled'],
            default: 'unassigned'
        },
        deliveryPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner', default: null },
        assignedAt: { type: Date },
        acceptedAt: { type: Date },
        /** List of partners who were offered this order (to avoid repeats and track timeouts) */
        offeredTo: [{
            partnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner' },
            at: { type: Date, default: Date.now },
            action: { type: String, enum: ['offered', 'rejected', 'timeout'], default: 'offered' },
            allowOverLimit: { type: Boolean, default: false },
            requiredCashForOrder: { type: Number, default: 0 }
        }],
        /** Current radius-expansion attempt (1 = first tier, increments every ~20s) */
        dispatchAttempt: { type: Number, default: 1, min: 1 },
        dispatchingAt: { type: Date }
    },
    { _id: false }
);

const deliveryStateSchema = new mongoose.Schema(
    {
        currentPhase: {
            type: String,
            enum: [
                'en_route_to_pickup',
                'at_pickup',
                'en_route_to_delivery',
                'at_drop',
                'delivered',
                'completed'
            ],
            default: 'en_route_to_pickup'
        },
        status: { type: String, default: '' },
        reachedPickupAt: { type: Date, default: null },
        reachedDropAt: { type: Date, default: null },
        pickedUpAt: { type: Date, default: null },
        deliveredAt: { type: Date, default: null }
    },
    { _id: false }
);

const statusHistorySchema = new mongoose.Schema(
    {
        at: { type: Date, default: Date.now },
        byRole: { type: String, enum: ['USER', 'RESTAURANT', 'DELIVERY_PARTNER', 'ADMIN', 'SYSTEM'] },
        byId: { type: mongoose.Schema.Types.ObjectId },
        from: { type: String },
        to: { type: String },
        note: { type: String, default: '' }
    },
    { _id: false }
);

const orderEntityRatingSchema = new mongoose.Schema(
    {
        rating: { type: Number, min: 1, max: 5 },
        comment: { type: String, default: '', trim: true },
        ratedAt: { type: Date, default: Date.now }
    },
    { _id: false }
);

const orderRatingsSchema = new mongoose.Schema(
    {
        restaurant: { type: orderEntityRatingSchema, default: undefined },
        deliveryPartner: { type: orderEntityRatingSchema, default: undefined }
    },
    { _id: false }
);

const deliveryVerificationSchema = new mongoose.Schema(
    {
        dropOtp: {
            required: { type: Boolean, default: false },
            verified: { type: Boolean, default: false }
        },
        pickupOtp: {
            required: { type: Boolean, default: true },
            verified: { type: Boolean, default: false },
            requestedAt: { type: Date, default: null }
        }
    },
    { _id: false }
);

const callAlertSchema = new mongoose.Schema(
    {
        primaryCallStatus: {
            type: String,
            enum: ['none', 'in_progress', 'completed', 'failed', 'skipped'],
            default: 'none'
        },
        primaryCalledAt: { type: Date, default: null },
        primaryPhoneNumber: { type: String, default: '', trim: true },
        primaryCampaignResponse: { type: mongoose.Schema.Types.Mixed, default: null },

        secondaryCallStatus: {
            type: String,
            enum: ['none', 'in_progress', 'completed', 'failed', 'skipped'],
            default: 'none'
        },
        secondaryCalledAt: { type: Date, default: null },
        secondaryPhoneNumber: { type: String, default: '', trim: true },
        secondaryCampaignResponse: { type: mongoose.Schema.Types.Mixed, default: null },

        autoCancelStatus: {
            type: String,
            enum: ['none', 'in_progress', 'cancelled', 'skipped'],
            default: 'none'
        },
        autoCancelledAt: { type: Date, default: null },
        autoCancelReason: { type: String, default: '' }
    },
    { _id: false }
);

const orderSchema = new mongoose.Schema(
    {
        order_id: {
            type: String,
            unique: true,
            sparse: true,
            index: true
        },
        /** Compatibility alias: satisfies rogue unique index 'orderId_1' found in legacy deployments. */
        orderId: {
            type: String,
            unique: true,
            sparse: true,
            index: true
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodUser',
            required: true
        },
        restaurantId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodRestaurant',
            required: true
        },
        zoneId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodZone',
            index: true
        },
        transactionId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodTransaction',
            index: true
        },
        items: {
            type: [orderItemSchema],
            required: true,
            validate: (v) => Array.isArray(v) && v.length > 0
        },
        deliveryAddress: {
            type: deliveryAddressSchema,
            required: true
        },
        customerName: { type: String, default: '', trim: true },
        customerPhone: { type: String, default: '', trim: true },
        /** Who typed the order in: the customer (app/web), admin (phone order) or the restaurant (outside order). */
        placedBy: { type: String, enum: ['customer', 'admin', 'restaurant'], default: 'customer' },
        pricing: {
            type: pricingSchema,
            required: false
        },
        /**
         * Denormalized payment snapshot for fast reads & legacy clients.
         * Authoritative audit trail: collection `food_order_payments` (FoodOrderPayment model).
         */
        payment: {
            type: paymentSchema,
            required: false
        },
        orderStatus: {
            type: String,
            enum: [
                'created',
                'confirmed',
                'preparing',
                'ready_for_pickup',
                'reached_pickup',
                'picked_up',
                'reached_drop',
                'delivered',
                'cancelled_by_user',
                'cancelled_by_restaurant',
                'cancelled_by_admin',
                'dead'
            ],
            default: 'created'
        },
        dispatch: {
            type: dispatchSchema,
            default: () => ({})
        },
        deliveryState: {
            type: deliveryStateSchema,
            default: () => ({})
        },
        statusHistory: {
            type: [statusHistorySchema],
            default: []
        },
        ratings: {
            type: orderRatingsSchema,
            default: () => ({})
        },
        restaurantNote: { type: String, default: '', trim: true },
        note: { type: String, default: '', trim: true },
        sendCutlery: { type: Boolean, default: true },
        deliveryFleet: { type: String, default: 'standard', trim: true },
        scheduledAt: { type: Date, default: null },
        riderEarning: { type: Number, default: 0, min: 0 },
        deliveryBonusAmount: { type: Number, default: 0, min: 0 },
        /** Restaurant -> customer distance in km, captured when the order is placed. */
        deliveryDistanceKm: { type: Number, default: null },
        platformProfit: { type: Number, default: 0, min: 0 },
        /** Plain 4-digit OTP for pickup at restaurant. */
        pickupOtp: { type: String, default: '', select: false },
        /** Plain 4-digit OTP for handover; cleared after successful verify (never expose to partner in API responses). */
        deliveryOtp: { type: String, default: '', select: false },
        deliveryVerification: {
            type: deliveryVerificationSchema,
            default: () => ({})
        },
        /** Latest rider location for this specific order (GeoJSON Point) */
        lastRiderLocation: {
            type: { type: String, enum: ['Point'] },
            coordinates: { type: [Number] }
        },
        callAlert: {
            type: callAlertSchema,
            default: () => ({})
        },
        isPriority: {
            type: Boolean,
            default: false,
            index: true
        },
        priorityLevel: {
            type: Number,
            default: 0
        },
        customerSubscription: {
            type: mongoose.Schema.Types.Mixed,
            default: null
        }
    },
    {
        collection: 'food_orders',
        timestamps: true
    }
);

orderSchema.index({ 'deliveryAddress.location': '2dsphere' });
orderSchema.index({ lastRiderLocation: '2dsphere' });
orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ restaurantId: 1, orderStatus: 1, createdAt: -1 });
orderSchema.index({ restaurantId: 1, isPriority: -1, orderStatus: 1, createdAt: -1 });
orderSchema.index({ 'dispatch.deliveryPartnerId': 1, orderStatus: 1 });
orderSchema.index({ 'dispatch.status': 1, orderStatus: 1 });
orderSchema.index({ orderStatus: 1, 'callAlert.primaryCallStatus': 1, createdAt: 1 });
orderSchema.index({ orderStatus: 1, 'callAlert.secondaryCallStatus': 1, 'callAlert.primaryCalledAt': 1 });
orderSchema.index({ orderStatus: 1, 'callAlert.secondaryCallStatus': 1, 'callAlert.secondaryCalledAt': 1, 'callAlert.autoCancelStatus': 1 });
orderSchema.index({ 'dispatch.status': 1, orderStatus: 1, updatedAt: -1 });
orderSchema.index({ 'dispatch.deliveryPartnerId': 1, 'dispatch.status': 1, updatedAt: -1 });
orderSchema.index({ 'payment.status': 1, createdAt: -1 });
orderSchema.index({ 'payment.method': 1, createdAt: -1 });

orderSchema.pre('save', async function (next) {
    if (!this.order_id) {
        const timestamp = Date.now().toString().slice(-4);
        const random = Math.floor(100 + Math.random() * 900);
        this.order_id = `FOD-${timestamp}${random}`;
    }
    // Synchronize camelCase alias to satisfy unique index 'orderId_1'
    if (this.order_id) {
        this.orderId = this.order_id;
    }
    next();
});

export const FoodOrder = mongoose.model('FoodOrder', orderSchema);

const settingsSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true, trim: true },
        dispatchMode: { type: String, enum: ['auto'], default: 'auto' },

        updatedBy: {
            role: { type: String },
            adminId: { type: mongoose.Schema.Types.ObjectId },
            at: { type: Date }
        }
    },
    { collection: 'food_settings', timestamps: true }
);

export const FoodSettings = mongoose.model('FoodSettings', settingsSchema);
