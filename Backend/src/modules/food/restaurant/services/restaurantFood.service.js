import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { FoodItem } from '../../admin/models/food.model.js';
import { FoodCategory } from '../../admin/models/category.model.js';
import { FoodRestaurant } from '../models/restaurant.model.js';
import { resolveStoredUploadPath, uploadFoodImage } from '../../../../services/upload.service.js';
import {
    extractRawFoodVariants,
    getFoodDisplayPrice,
    hasFoodVariants,
    normalizeFoodVariantsInput
} from '../../admin/services/foodVariant.service.js';
import {
    backfillLegacyCategoryWorkflow,
    categoryAllowsFoodType,
    GLOBAL_CATEGORY_FILTER
} from '../../shared/categoryWorkflow.js';
import { parseQueryLimit, parseQueryPage } from '../../../../utils/helpers.js';

const toStr = (v) => (v != null ? String(v).trim() : '');
const APPROVED_CATEGORY_FILTER = [
    { approvalStatus: 'approved' },
    { approvalStatus: { $exists: false }, isApproved: { $ne: false } }
];

const normalizeFoodType = (v) => {
    const t = String(v || '').trim();
    if (!t) return 'Non-Veg';
    if (t === 'Veg') return 'Veg';
    if (t === 'Non-Veg') return 'Non-Veg';
    if (t === 'Egg') return 'Non-Veg';
    return 'Non-Veg';
};

const CLOUDINARY_HOST_RE = /res\.cloudinary\.com/i;
const isCloudinaryUrl = (value) => CLOUDINARY_HOST_RE.test(String(value || ''));
const isLocalUploadUrl = (value) => /^\/uploads\//i.test(String(value || ''));

const shouldUploadImageUrl = (value) => {
    const url = toStr(value);
    if (!url) return false;
    if (isCloudinaryUrl(url)) return false;
    if (isLocalUploadUrl(url)) return false;
    if (/^data:/i.test(url) || /^blob:/i.test(url)) return false;
    return /^https?:\/\//i.test(url);
};

const downloadImageBuffer = async (url) => {
    if (typeof fetch !== 'function') {
        throw new Error('Image download is not supported in this runtime');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
            throw new Error(`Failed to download image (${response.status})`);
        }
        const arrayBuffer = await response.arrayBuffer();
        return Buffer.from(arrayBuffer);
    } finally {
        clearTimeout(timeoutId);
    }
};

const MAX_BULK_ITEMS = 500;
const BULK_CONCURRENCY = 5;

const ensureLocalImageUrl = async (value) => {
    const url = toStr(value);
    if (!url) return '';
    if (!shouldUploadImageUrl(url)) return url;
    const buffer = await downloadImageBuffer(url);
    return await uploadFoodImage(buffer);
};

const asyncPool = async (limit, items, iterator) => {
    const results = [];
    const executing = new Set();

    for (let i = 0; i < items.length; i++) {
        const p = Promise.resolve().then(() => iterator(items[i], i));
        results.push(p);
        executing.add(p);

        const cleanup = () => executing.delete(p);
        p.then(cleanup).catch(cleanup);

        if (executing.size >= limit) {
            await Promise.race(executing);
        }
    }

    return Promise.all(results);
};

const getCreateFoodPricing = (body = {}) => {
    const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
    const codPrice = body.codPrice !== undefined && body.codPrice !== null && body.codPrice !== ''
        ? Number(body.codPrice)
        : null;
    const prepaidPrice = body.prepaidPrice !== undefined && body.prepaidPrice !== null && body.prepaidPrice !== ''
        ? Number(body.prepaidPrice)
        : null;

    if (variants.length > 0) {
        return {
            price: getFoodDisplayPrice({ variants }),
            codPrice,
            prepaidPrice,
            variants
        };
    }

    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) throw new ValidationError('Price is invalid');
    return {
        price,
        codPrice,
        prepaidPrice: prepaidPrice ?? price,
        variants: []
    };
};

const getUpdatedFoodPricing = (existing = {}, body = {}) => {
    const variantsTouched = body.variants !== undefined || body.variations !== undefined;
    const existingHasVariants = hasFoodVariants(existing);
    const update = {};

    if (variantsTouched) {
        const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
        update.variants = variants;

        if (variants.length > 0) {
            update.price = getFoodDisplayPrice({ variants });
            return update;
        }

        const nextBasePrice = body.price !== undefined ? Number(body.price) : Number(existingHasVariants ? NaN : existing.price);
        if (!Number.isFinite(nextBasePrice) || nextBasePrice < 0) {
            throw new ValidationError('Base price is required when variants are removed');
        }
        update.price = nextBasePrice;
        return update;
    }

    if (body.price !== undefined) {
        if (existingHasVariants) {
            throw new ValidationError('Update variants instead of base price for foods with variants');
        }
        const price = Number(body.price);
        if (!Number.isFinite(price) || price < 0) throw new ValidationError('Price is invalid');
        update.price = price;
    }

    return update;
};

const getRestaurantContext = async (restaurantId) => {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(String(restaurantId))) {
        throw new ValidationError('Invalid restaurant id');
    }

    const restaurant = await FoodRestaurant.findById(restaurantId)
        .select('pureVegRestaurant')
        .lean();
    if (!restaurant?._id) {
        throw new ValidationError('Restaurant not found');
    }

    return {
        restaurantId: new mongoose.Types.ObjectId(String(restaurantId)),
        pureVegRestaurant: restaurant.pureVegRestaurant === true
    };
};

const getAccessibleCategoryFilter = (context) => ({
    $or: [
        { restaurantId: context.restaurantId, $or: APPROVED_CATEGORY_FILTER },
        {
            $and: [
                { $or: GLOBAL_CATEGORY_FILTER },
                { $or: APPROVED_CATEGORY_FILTER }
            ]
        }
    ]
});

const resolveCategoryForRestaurant = async (context, body = {}) => {
    const categoryIdRaw = toStr(body.categoryId);
    const categoryNameRaw = toStr(body.categoryName);
    const foodType = normalizeFoodType(body.foodType);

    if (!categoryIdRaw && !categoryNameRaw) {
        return { categoryObjectId: undefined, categoryName: '' };
    }

    const baseFilter = {
        ...getAccessibleCategoryFilter(context),
        isActive: { $ne: false }
    };
    if (context.pureVegRestaurant) {
        baseFilter.foodTypeScope = { $in: ['Veg', 'Both'] };
    }

    let category = null;
    if (categoryIdRaw) {
        if (!mongoose.Types.ObjectId.isValid(categoryIdRaw)) {
            throw new ValidationError('Invalid category id');
        }

        category = await FoodCategory.findOne({
            _id: new mongoose.Types.ObjectId(categoryIdRaw),
            ...baseFilter
        }).lean();
    } else {
        const exact = `^${String(categoryNameRaw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
        const matches = await FoodCategory.find({
            ...baseFilter,
            name: { $regex: exact, $options: 'i' }
        })
            .sort({ createdAt: -1 })
            .limit(2)
            .lean();
        if (matches.length > 1) {
            throw new ValidationError('Multiple categories share this name. Please choose a specific category.');
        }
        category = matches[0] || null;

        // Automatically create category if not found by name
        if (!category) {
            category = await FoodCategory.create({
                name: categoryNameRaw,
                restaurantId: context.restaurantId,
                createdByRestaurantId: context.restaurantId,
                foodTypeScope: context.pureVegRestaurant ? 'Veg' : 'Both',
                approvalStatus: 'approved',
                isApproved: true,
                isActive: true
            });
        }
    }

    if (!category?._id) {
        throw new ValidationError('Category lookup failed');
    }

    await backfillLegacyCategoryWorkflow([category]);

    if (String(category.approvalStatus || '') !== 'approved') {
        throw new ValidationError('This category is awaiting admin approval');
    }
    if (context.pureVegRestaurant && String(category.foodTypeScope || '') === 'Non-Veg') {
        throw new ValidationError('Pure veg restaurants can only use veg categories');
    }
    if (!categoryAllowsFoodType(category.foodTypeScope, foodType)) {
        throw new ValidationError(`This ${category.foodTypeScope} category cannot accept ${foodType} food`);
    }

    return {
        categoryObjectId: category._id,
        categoryName: category.name || '',
        category
    };
};

export async function createRestaurantFood(restaurantId, body = {}) {
    const context = await getRestaurantContext(restaurantId);

    const name = toStr(body.name);
    if (!name) throw new ValidationError('Item name is required');
    if (name.length > 200) throw new ValidationError('Item name is too long');

    const { price, codPrice, prepaidPrice, variants } = getCreateFoodPricing(body);

    const description = toStr(body.description);
    const image = await ensureLocalImageUrl(body.image || body.imageUrl || body.photoUrl || body.photo);
    const isAvailable = body.isAvailable !== false;
    const isRecommended = Boolean(body.isRecommended);
    const foodType = normalizeFoodType(body.foodType);
    const preparationTime = toStr(body.preparationTime);
    const { categoryObjectId, categoryName } = await resolveCategoryForRestaurant(context, { ...body, foodType });

    const doc = await FoodItem.create({
        restaurantId,
        categoryId: categoryObjectId,
        categoryName: categoryName || '',
        name,
        description,
        price,
        prepaidPrice: prepaidPrice ?? price,
        codPrice: codPrice ?? null,
        priceOnOtherPlatforms: body.priceOnOtherPlatforms ? Number(body.priceOnOtherPlatforms) : null,
        otherPlatformGst: body.otherPlatformGst !== undefined && body.otherPlatformGst !== null
            ? Number(body.otherPlatformGst)
            : null,
        variants,
        addons: Array.isArray(body.addons) ? body.addons.map(a => ({ name: toStr(a?.name), price: Math.max(0, Number(a?.price || 0)) })).filter(a => Boolean(a.name)) : [],
        image,
        foodType,
        isAvailable,
        isRecommended,
        preparationTime,
        approvalStatus: 'pending',
        requestedAt: new Date()
    });

    try {
        const { notifyAdminsSafely } = await import('../../../../core/notifications/firebase.service.js');
        void notifyAdminsSafely({
            title: 'New Product Approval Request ðŸ”',
            body: `Restaurant has submitted a new item "${doc.name}" for approval.`,
            data: {
                type: 'approval_request',
                subType: 'food',
                id: String(doc._id)
            }
        });
    } catch (e) {
        // eslint-disable-next-line no-console
        console.error('Failed to notify admins of new food approval request:', e);
    }

    return doc.toObject();
}

export async function updateRestaurantFood(restaurantId, foodId, body = {}) {
    const context = await getRestaurantContext(restaurantId);
    if (!foodId || !mongoose.Types.ObjectId.isValid(String(foodId))) {
        throw new ValidationError('Invalid food id');
    }

    const existing = await FoodItem.findOne({ _id: foodId, restaurantId }).lean();
    if (!existing) return null;

    const update = {};

    if (body.name !== undefined) {
        const name = toStr(body.name);
        if (!name) throw new ValidationError('Item name is required');
        if (name.length > 200) throw new ValidationError('Item name is too long');
        update.name = name;
    }
    if (body.description !== undefined) update.description = toStr(body.description);
    if (body.image !== undefined) update.image = toStr(body.image);
    if (body.priceOnOtherPlatforms !== undefined) update.priceOnOtherPlatforms = body.priceOnOtherPlatforms ? Number(body.priceOnOtherPlatforms) : null;
    if (body.codPrice !== undefined) update.codPrice = body.codPrice !== null && body.codPrice !== "" ? Number(body.codPrice) : null;
    if (body.prepaidPrice !== undefined) update.prepaidPrice = body.prepaidPrice !== null && body.prepaidPrice !== "" ? Number(body.prepaidPrice) : null;
    if (body.otherPlatformGst !== undefined) {
        update.otherPlatformGst = body.otherPlatformGst !== null && body.otherPlatformGst !== ''
            ? Number(body.otherPlatformGst)
            : null;
    }
    Object.assign(update, getUpdatedFoodPricing(existing, body));
    if (body.isAvailable !== undefined) update.isAvailable = body.isAvailable !== false;
    if (body.isRecommended !== undefined) update.isRecommended = Boolean(body.isRecommended);
    if (body.preparationTime !== undefined) update.preparationTime = toStr(body.preparationTime);

    const targetFoodType = body.foodType !== undefined ? normalizeFoodType(body.foodType) : normalizeFoodType(existing.foodType);
    if (body.foodType !== undefined) update.foodType = targetFoodType;

    if (
        body.categoryId !== undefined ||
        body.categoryName !== undefined ||
        body.foodType !== undefined
    ) {
        const { categoryObjectId, categoryName } = await resolveCategoryForRestaurant(context, {
            categoryId: body.categoryId !== undefined ? body.categoryId : existing.categoryId,
            categoryName: body.categoryName !== undefined ? body.categoryName : existing.categoryName,
            foodType: targetFoodType
        });
        update.categoryId = categoryObjectId;
        update.categoryName = categoryName || '';
    }

    if (body.addons !== undefined) {
        update.addons = Array.isArray(body.addons) ? body.addons.map(a => ({ name: toStr(a?.name), price: Math.max(0, Number(a?.price || 0)) })).filter(a => Boolean(a.name)) : [];
    }
    const approvalRequiredKeys = ['name', 'description', 'price', 'variants', 'addons', 'image', 'priceOnOtherPlatforms', 'otherPlatformGst', 'foodType', 'categoryId', 'categoryName'];
    const shouldResubmitForApproval = Object.keys(update).some(key => approvalRequiredKeys.includes(key));

    if (shouldResubmitForApproval) {
        update.approvalStatus = 'pending';
        update.requestedAt = new Date();
        update.rejectionReason = '';
        update.approvedAt = null;
        update.rejectedAt = null;
    }

    const updated = await FoodItem.findOneAndUpdate(
        { _id: foodId, restaurantId },
        { $set: update },
        { new: true }
    ).lean();

    if (updated && shouldResubmitForApproval) {
        try {
            const { notifyAdminsSafely } = await import('../../../../core/notifications/firebase.service.js');
            void notifyAdminsSafely({
                title: 'Updated Product Approval Request',
                body: `Restaurant has updated and resubmitted "${updated.name}" for approval.`,
                data: {
                    type: 'approval_request',
                    subType: 'food',
                    id: String(updated._id)
                }
            });
        } catch (e) {
            console.error('Failed to notify admins of resubmitted food approval request:', e);
        }
    }

    return updated;
}

export async function bulkCreateFood(restaurantId, items = []) {
    const context = await getRestaurantContext(restaurantId);
    const results = {
        successCount: 0,
        errorCount: 0,
        errors: []
    };

    if (!Array.isArray(items) || items.length === 0) {
        return results;
    }

    const processedItems = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
            const name = toStr(item.name);
            if (!name) {
                results.errorCount++;
                results.errors.push(`Row ${i + 1}: Name is required`);
                continue;
            }

            const { price, variants } = sanitizeFoodPricing(item);
            const foodType = normalizeFoodType(item.foodType);
            const { categoryObjectId, categoryName } = await resolveCategoryForRestaurant(context, { ...item, foodType });
            const image = await ensureLocalImageUrl(item.image || item.imageUrl || item.photoUrl || item.photo);

            processedItems.push({
                restaurantId,
                categoryId: categoryObjectId,
                categoryName: categoryName || '',
                name,
                description: toStr(item.description),
                price,
                priceOnOtherPlatforms: item.priceOnOtherPlatforms ? Number(item.priceOnOtherPlatforms) : null,
                otherPlatformGst: item.otherPlatformGst !== undefined && item.otherPlatformGst !== null
                    ? Number(item.otherPlatformGst)
                    : null,
                variants,
                image,
                foodType,
                isAvailable: item.isAvailable !== false,
                isRecommended: Boolean(item.isRecommended),
                preparationTime: toStr(item.preparationTime),
                approvalStatus: 'pending',
                requestedAt: new Date()
            });
            results.successCount++;
        } catch (err) {
            results.errorCount++;
            results.errors.push(`Row ${i + 1}: ${err.message}`);
        }
    }

    if (processedItems.length > 0) {
        const docs = await FoodItem.insertMany(processedItems);
        try {
            const { notifyAdminsSafely } = await import('../../../../core/notifications/firebase.service.js');
            void notifyAdminsSafely({
                title: 'Bulk Products Approval Request 📦',
                body: `Restaurant has uploaded ${docs.length} items for approval.`,
                data: {
                    type: 'approval_request',
                    subType: 'food_bulk',
                    count: String(docs.length)
                }
            });
        } catch (e) {
            console.error('Failed to notify admins of bulk food approval request:', e);
        }
    }

    return results;
}

export async function deleteRestaurantFood(restaurantId, foodId) {
    if (!foodId || !mongoose.Types.ObjectId.isValid(String(foodId))) {
        throw new ValidationError('Invalid food id');
    }

    const foodItem = await FoodItem.findOne({
        _id: foodId,
        restaurantId
    }).lean();

    if (!foodItem) {
        return false;
    }

    await FoodItem.findByIdAndDelete(foodId);
    return true;
}

export async function listRestaurantFoods(restaurantId, query = {}) {
    const page = Math.max(1, parseInt(query.page) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter = {
        restaurantId,
        isAvailable: { $ne: false }
    };

    if (query.categoryId && mongoose.Types.ObjectId.isValid(String(query.categoryId))) {
        filter.categoryId = query.categoryId;
    }

    if (query.search) {
        const term = String(query.search).trim();
        if (term) {
            filter.name = { $regex: term, $options: 'i' };
        }
    }

    const [list, total] = await Promise.all([
        FoodItem.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodItem.countDocuments(filter)
    ]);

    const restaurantIds = [...new Set(list.map((f) => f.restaurantId).filter(Boolean))];
    const restaurants = restaurantIds.length
        ? await FoodRestaurant.find({ _id: { $in: restaurantIds } })
            .select('restaurantName')
            .lean()
        : [];
    const restaurantMap = new Map(
        restaurants.map((r) => [String(r._id), r.restaurantName])
    );

    const foods = list.map((f) => ({
        id: f._id,
        _id: f._id,
        restaurantId: f.restaurantId,
        restaurantName: restaurantMap.get(String(f.restaurantId)) || '',
        categoryId: f.categoryId || null,
        categoryName: f.categoryName || '',
        name: f.name,
        description: f.description || '',
        price: getFoodDisplayPrice(f),
        prepaidPrice: f.prepaidPrice != null ? Number(f.prepaidPrice) : getFoodDisplayPrice(f),
        codPrice: f.codPrice != null ? Number(f.codPrice) : null,
        image: resolveStoredUploadPath(f.image || ''),
        variants: serializeFoodVariants(f.variants),
        addons: Array.isArray(f.addons) ? f.addons : [],
        foodType: f.foodType || 'Non-Veg',
        isAvailable: f.isAvailable !== false,
        isRecommended: Boolean(f.isRecommended),
        approvalStatus: f.approvalStatus || 'approved'
    }));

    return { foods, total, page, limit };
}

export async function deleteFood(userId, foodId) {
    const context = await getRestaurantContext(userId);
    if (!mongoose.Types.ObjectId.isValid(foodId)) {
        throw new ValidationError("Invalid food ID");
    }
    const foodItem = await FoodItem.findOne({
        _id: foodId,
        restaurantId: context.restaurantId
    });
    if (!foodItem) {
        throw new ValidationError("Food item not found or unauthorized");
    }
    await FoodItem.findByIdAndDelete(foodId);
    return { success: true, message: "Food item deleted successfully" };
}

/** Public: approved food items for user app (zone-scoped, paginated). */
export async function listPublicApprovedFoods(query = {}) {
    const limit = parseQueryLimit(query.limit, 100, 1000);
    const page = parseQueryPage(query.page, 1);
    const skip = (page - 1) * limit;

    const filter = {
        approvalStatus: 'approved',
        isAvailable: { $ne: false }
    };

    const zoneIdRaw = String(query.zoneId || '').trim();
    if (zoneIdRaw && mongoose.Types.ObjectId.isValid(zoneIdRaw)) {
        const zoneRestaurants = await FoodRestaurant.distinct('_id', {
            zoneId: new mongoose.Types.ObjectId(zoneIdRaw),
            status: 'approved'
        });
        filter.restaurantId = { $in: zoneRestaurants };
    }

    // Home "Popular Dishes Nearby": if admin has pinned dishes (isFeaturedNearby) in this zone,
    // show only those. Installed apps call this with `limit=16` and no page, so that request
    // shape is treated as the home section; newer clients can pass `featured=1`.
    const wantsFeatured = ['1', 'true'].includes(String(query.featured || '').toLowerCase())
        || (Number(query.limit) === 16 && !query.page);
    if (wantsFeatured && await FoodItem.exists({ ...filter, isFeaturedNearby: true })) {
        filter.isFeaturedNearby = true;
    }

    const [list, total] = await Promise.all([
        FoodItem.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodItem.countDocuments(filter)
    ]);

    const restaurantIds = Array.from(
        new Set(list.map((f) => String(f.restaurantId)).filter(Boolean))
    );
    const [restaurants, outletTimingsDocs] = await Promise.all([
        restaurantIds.length
            ? FoodRestaurant.find({ _id: { $in: restaurantIds } })
                .select('restaurantName slug isAcceptingOrders isActive status openingTime closingTime deliveryTimings openDays operatingHours isOperating')
                .lean()
            : Promise.resolve([]),
        restaurantIds.length
            ? (async () => {
                try {
                    const { FoodRestaurantOutletTimings } = await import('../models/outletTimings.model.js');
                    return await FoodRestaurantOutletTimings.find({ restaurantId: { $in: restaurantIds } }).lean();
                } catch {
                    return [];
                }
            })()
            : Promise.resolve([])
    ]);

    const outletTimingsMap = new Map((outletTimingsDocs || []).map(doc => [String(doc.restaurantId), doc.timings || []]));

    const isRestaurantOpenNow = (r) => {
        if (!r) return false;
        if (r.status !== 'approved') return false;
        if (r.isActive === false) return false;
        if (r.isAcceptingOrders === false) return false;
        if (r.isOperating === false) return false;

        const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const currentDay = dayNames[now.getDay()];
        const currentAbbr = currentDay.slice(0, 3).toLowerCase();

        // 1. Check explicit outlet timings if configured
        const outletTimings = outletTimingsMap.get(String(r._id));
        if (Array.isArray(outletTimings) && outletTimings.length > 0) {
            const todayTiming = outletTimings.find((t) => {
                const dayStr = String(t?.day || '').trim().toLowerCase();
                return dayStr === currentDay.toLowerCase() || dayStr.startsWith(currentAbbr);
            });
            if (todayTiming) {
                if (todayTiming.isOpen === false) return false;
                const openTime = todayTiming.openingTime;
                const closeTime = todayTiming.closingTime;
                if (openTime && closeTime) {
                    const parseMins = (t) => {
                        if (!t || typeof t !== 'string') return null;
                        const parts = t.trim().split(':').map(Number);
                        return (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1]))
                            ? parts[0] * 60 + parts[1]
                            : null;
                    };
                    const openM = parseMins(openTime);
                    const closeM = parseMins(closeTime);
                    if (openM !== null && closeM !== null) {
                        const nowM = now.getHours() * 60 + now.getMinutes();
                        if (openM < closeM) {
                            if (nowM < openM || nowM > closeM) return false;
                        } else if (openM > closeM) {
                            if (nowM < openM && nowM > closeM) return false;
                        }
                    }
                }
                return true;
            }
        }

        // 2. Fallback to openDays and openingTime/closingTime on restaurant doc
        if (Array.isArray(r.openDays) && r.openDays.length > 0) {
            const isOpenToday = r.openDays.some((d) => {
                const s = String(d).trim().toLowerCase();
                return s === currentDay.toLowerCase() || s === currentAbbr || currentDay.toLowerCase().startsWith(s);
            });
            if (!isOpenToday) return false;
        }

        const openTime = r.deliveryTimings?.openingTime || r.openingTime;
        const closeTime = r.deliveryTimings?.closingTime || r.closingTime;

        if (openTime && closeTime) {
            const parseMins = (t) => {
                if (!t || typeof t !== 'string') return null;
                const raw = t.trim().toLowerCase();
                const ampm = raw.match(/^(\d{1,2}):(\d{2})(?:::(\d{2}))?\s*([ap]m)$/);
                if (ampm) {
                    let h = Number(ampm[1]);
                    const m = Number(ampm[2]);
                    if (ampm[3] === 'pm' && h < 12) h += 12;
                    if (ampm[3] === 'am' && h === 12) h = 0;
                    return h * 60 + m;
                }
                const parts = raw.split(':').map(Number);
                return (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1]))
                    ? parts[0] * 60 + parts[1]
                    : null;
            };
            const openM = parseMins(openTime);
            const closeM = parseMins(closeTime);
            if (openM !== null && closeM !== null) {
                const nowM = now.getHours() * 60 + now.getMinutes();
                if (openM < closeM) {
                    if (nowM < openM || nowM > closeM) return false;
                } else if (openM > closeM) {
                    if (nowM < openM && nowM > closeM) return false;
                }
            }
        }

        return true;
    };

    const restaurantMap = new Map(
        restaurants.map((r) => [String(r._id), r])
    );

    const foods = list.map((f) => {
        const rest = restaurantMap.get(String(f.restaurantId));
        const isRestOpen = rest ? isRestaurantOpenNow(rest) : false;

        return {
            id: f._id,
            _id: f._id,
            restaurantId: f.restaurantId,
            restaurantName: rest?.restaurantName || '',
            restaurantSlug: rest?.slug || String(f.restaurantId || ''),
            isRestaurantOpen: isRestOpen,
            restaurant: rest ? {
                _id: rest._id,
                id: rest._id,
                name: rest.restaurantName,
                slug: rest.slug,
                isAcceptingOrders: rest.isAcceptingOrders,
                isActive: rest.isActive,
                status: rest.status,
                openingTime: rest.openingTime,
                closingTime: rest.closingTime,
                openDays: rest.openDays,
                deliveryTimings: rest.deliveryTimings,
                outletTimings: outletTimingsMap.get(String(rest._id)) || []
            } : null,
            categoryId: f.categoryId || null,
            categoryName: f.categoryName || '',
            name: f.name,
            description: f.description || '',
            price: getFoodDisplayPrice(f),
            prepaidPrice: f.prepaidPrice != null ? Number(f.prepaidPrice) : getFoodDisplayPrice(f),
            codPrice: f.codPrice != null ? Number(f.codPrice) : null,
            image: resolveStoredUploadPath(f.image || ''),
            foodType: f.foodType || 'Non-Veg',
            isAvailable: f.isAvailable !== false,
            isRecommended: Boolean(f.isRecommended),
            approvalStatus: f.approvalStatus || 'approved'
        };
    });

    return { foods, total, page, limit };
}
