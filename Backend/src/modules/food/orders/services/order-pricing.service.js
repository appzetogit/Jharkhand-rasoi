import mongoose from 'mongoose';
import { FoodOrder } from '../models/order.model.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { FoodFeeSettings } from '../../admin/models/feeSettings.model.js';
import { FoodBusinessSettings } from '../../admin/models/businessSettings.model.js';
import { FoodOffer } from '../../admin/models/offer.model.js';
import { FoodOfferUsage } from '../../admin/models/offerUsage.model.js';
import { FoodZone } from '../../admin/models/zone.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { haversineKm } from './order.helpers.js';
import { getDrivingDistances } from '../../../../services/googleMaps.service.js';
import { getReferralQuote } from '../../user/services/referralUsage.service.js';
import { applyPaymentModePrices, sumLineTotals } from './order-item-price.service.js';

function isOfferEndDateValid(endDate, now = new Date()) {
  if (!endDate) return true;
  const end = new Date(endDate);
  if (Number.isNaN(end.getTime())) return false;
  end.setUTCHours(23, 59, 59, 999);
  return now.getTime() <= end.getTime();
}

export async function calculateOrderPricing(userId, dto) {
  const restaurant = await FoodRestaurant.findById(dto.restaurantId)
    .select("status location itemDiscounts zoneId")
    .lean();
  if (!restaurant) throw new ValidationError("Restaurant not found");

  const businessSettings = await FoodBusinessSettings.findOne().select('maintenanceMode').lean();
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
    throw new ValidationError("Restaurant not available");

  // Resolve COD / prepaid unit prices from the restaurant's catalog.
  const items = await applyPaymentModePrices(Array.isArray(dto.items) ? dto.items : [], {
    restaurantId: dto.restaurantId,
    paymentMethod: dto.paymentMethod,
  });
  let itemDiscountTotal = 0;
  let subtotal = 0;
  let eligibleSubtotalForCoupon = 0;

  items.forEach((it) => {
    const price = Number(it.price) || 0;
    const qty = Number(it.quantity) || 1;
    let hasItemDiscount = false;
    
    subtotal += price * qty;
    if (!hasItemDiscount) {
      eligibleSubtotalForCoupon += price * qty;
    }
  });
  itemDiscountTotal = Math.floor(itemDiscountTotal);

  const feeSettings = await FoodFeeSettings.findOne({ isActive: true })
    .sort({ createdAt: -1 })
    .lean();
  
  if (!feeSettings) {
    throw new ValidationError("Fee settings are not configured by admin.");
  }

  const packagingFee = feeSettings.packagingFee != null ? Number(feeSettings.packagingFee) : NaN;
  if (!Number.isFinite(packagingFee)) {
    throw new ValidationError("Packaging fee is not configured by admin.");
  }

  const platformFee = feeSettings.platformFee != null ? Number(feeSettings.platformFee) : NaN;
  if (!Number.isFinite(platformFee)) {
    throw new ValidationError("Platform fee is not configured by admin.");
  }

  const freeUpTo = Number(feeSettings.freeDeliveryUpTo || 0);
  let distanceKm = null;
  const pRCoords = restaurant?.location?.coordinates;
  const pDCoords = dto?.deliveryAddress?.location?.coordinates ||
    (Number.isFinite(Number(dto?.deliveryAddress?.longitude)) && Number.isFinite(Number(dto?.deliveryAddress?.latitude))
      ? [Number(dto.deliveryAddress.longitude), Number(dto.deliveryAddress.latitude)]
      : null);
  if (
    pRCoords?.length === 2 &&
    pDCoords?.length === 2
  ) {
    const [rLng, rLat] = pRCoords;
    const [dLng, dLat] = pDCoords;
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
  }
  const MAX_DELIVERY_DISTANCE_KM = 35;
  if (distanceKm !== null && distanceKm > MAX_DELIVERY_DISTANCE_KM) {
    throw new ValidationError(
      `Delivery address is outside the restaurant's delivery zone (${distanceKm.toFixed(1)} km away). Delivery is only available within ${MAX_DELIVERY_DISTANCE_KM} km.`
    );
  }

  let deliveryFee = 0;
  let deliveryFeeBreakdown = null;
  if (
    Number.isFinite(freeUpTo) &&
    freeUpTo > 0 &&
    subtotal >= freeUpTo
  ) {
    deliveryFee = 0;
  } else {
    const ranges = Array.isArray(feeSettings.deliveryFeeRanges)
      ? [...feeSettings.deliveryFeeRanges]
      : [];
    if (ranges.length > 0) {
      ranges.sort((a, b) => Number(a.min) - Number(b.min));
      let matched = null;
      for (let i = 0; i < ranges.length; i += 1) {
        const r = ranges[i] || {};
        const min = Number(r.min);
        const max = Number(r.max);
        const fee = Number(r.fee);
        if (
          !Number.isFinite(min) ||
          !Number.isFinite(max) ||
          !Number.isFinite(fee)
        ) {
          continue;
        }
        const isLast = i === ranges.length - 1;
        if (!Number.isFinite(distanceKm)) {
          continue;
        }
        const inRange = isLast
          ? distanceKm >= min
          : distanceKm >= min && distanceKm < max;
        if (inRange) {
          matched = fee;
          if (Number.isFinite(distanceKm)) {
            deliveryFeeBreakdown = {
              source: "distance",
              distanceKm,
              minKm: min,
              maxKm: max,
              fee,
            };
          }
          break;
        }
      }

      if (Number.isFinite(distanceKm) && !Number.isFinite(matched)) {
        const lastRange = ranges[ranges.length - 1];
        const lastFee = lastRange && Number.isFinite(Number(lastRange.fee))
          ? Number(lastRange.fee)
          : null;
        matched =
          lastFee ??
          (feeSettings.deliveryFee != null ? Number(feeSettings.deliveryFee) : 0);
        if (Number.isFinite(matched)) {
          deliveryFeeBreakdown = {
            source: 'distance',
            distanceKm,
            fee: matched,
            fallback: true,
          };
        }
      }

      deliveryFee = Number.isFinite(matched)
        ? matched
        : (feeSettings.deliveryFee != null ? Number(feeSettings.deliveryFee) : NaN);
    } else {
      deliveryFee = feeSettings.deliveryFee != null ? Number(feeSettings.deliveryFee) : NaN;
    }
    
    if (!Number.isFinite(deliveryFee)) {
      throw new ValidationError("Base delivery fee is not configured by admin.");
    }
  }

  const gstRate = feeSettings.gstRate != null ? Number(feeSettings.gstRate) : 0;
  const gstOnDeliveryFee = feeSettings.gstOnDeliveryFee != null ? Number(feeSettings.gstOnDeliveryFee) : 0;
  const gstOnPlatformFee = feeSettings.gstOnPlatformFee != null ? Number(feeSettings.gstOnPlatformFee) : 0;
  const gstOnPackagingFee = feeSettings.gstOnPackagingFee != null ? Number(feeSettings.gstOnPackagingFee) : 0;

  const itemTax = (Number.isFinite(gstRate) && gstRate > 0) ? (subtotal * (gstRate / 100)) : 0;
  const deliveryTax = (Number.isFinite(gstOnDeliveryFee) && gstOnDeliveryFee > 0) ? (deliveryFee * (gstOnDeliveryFee / 100)) : 0;
  const platformTax = (Number.isFinite(gstOnPlatformFee) && gstOnPlatformFee > 0) ? (platformFee * (gstOnPlatformFee / 100)) : 0;
  const packagingTax = (Number.isFinite(gstOnPackagingFee) && gstOnPackagingFee > 0) ? (packagingFee * (gstOnPackagingFee / 100)) : 0;

  const tax = Math.round(itemTax + deliveryTax + platformTax + packagingTax);

  let discount = 0;
  let appliedCoupon = null;
  let couponError = null;
  const codeRaw = dto.couponCode
    ? String(dto.couponCode).trim().toUpperCase()
    : "";

  if (codeRaw) {
    const now = new Date();
    let offer = await FoodOffer.findOne({ couponCode: codeRaw }).lean();

    if (!offer) {
      const { default: Promocode } = await import('../../../../models/Promocode.js');
      const promo = await Promocode.findOne({ code: codeRaw, restaurantId: dto.restaurantId }).lean();
      if (promo) {
        offer = {
          _id: promo._id,
          status: promo.isActive ? "active" : "inactive",
          startDate: promo.startDate,
          endDate: promo.expiryDate,
          restaurantScope: "selected",
          restaurantId: promo.restaurantId,
          minOrderValue: promo.minOrderAmount || 0,
          usageLimit: promo.usageLimit || 0,
          usedCount: promo.usageCount || 0,
          discountType: promo.discountType === 'PERCENTAGE' ? 'percentage' : 'flat',
          discountValue: promo.discountValue,
          maxDiscount: promo.maxDiscountAmount || 0,
          perUserLimit: 0,
          customerScope: "all"
        };
      }
    }

    if (offer) {
      const statusOk = offer.status === "active";
      const startOk = !offer.startDate || now >= new Date(offer.startDate);
      const endOk = isOfferEndDateValid(offer.endDate, now);
      const scopeOk =
        offer.restaurantScope !== "selected" ||
        String(offer.restaurantId || "") === String(dto.restaurantId || "");
      const minOk = subtotal >= (Number(offer.minOrderValue) || 0);
      let usageOk = true;
      if (
        Number(offer.usageLimit) > 0 &&
        Number(offer.usedCount || 0) >= Number(offer.usageLimit)
      ) {
        usageOk = false;
      }

      let perUserOk = true;
      if (userId && Number(offer.perUserLimit) > 0) {
        const usage = await FoodOfferUsage.findOne({
          offerId: offer._id,
          userId,
        }).lean();
        if (usage && Number(usage.count) >= Number(offer.perUserLimit)) {
          perUserOk = false;
        }
      }

      let firstOrderOk = true;
      if (userId && offer.customerScope === "first-time") {
        const c = await FoodOrder.countDocuments({
          userId: new mongoose.Types.ObjectId(userId),
        });
        firstOrderOk = c === 0;
      }
      if (userId && offer.isFirstOrderOnly === true) {
        const c2 = await FoodOrder.countDocuments({
          userId: new mongoose.Types.ObjectId(userId),
        });
        if (c2 > 0) firstOrderOk = false;
      }

      const allowed =
        statusOk &&
        startOk &&
        endOk &&
        scopeOk &&
        minOk &&
        usageOk &&
        perUserOk &&
        firstOrderOk;

      if (allowed) {
        if (eligibleSubtotalForCoupon <= 0) {
          couponError = "This coupon is not applicable on discounted items. Please try other items.";
        } else {
          if (offer.discountType === "percentage") {
            const raw = eligibleSubtotalForCoupon * (Number(offer.discountValue) / 100);
            const capped = Number(offer.maxDiscount)
              ? Math.min(raw, Number(offer.maxDiscount))
              : raw;
            discount = Math.max(0, Math.min(eligibleSubtotalForCoupon, Math.floor(capped)));
          } else {
            discount = Math.max(
              0,
              Math.min(
                eligibleSubtotalForCoupon,
                Math.floor(Number(offer.discountValue) || 0),
              ),
            );
          }
          appliedCoupon = { code: codeRaw, discount };
        }
      } else {
        if (!minOk) {
          couponError = `Minimum order value of ${offer.minOrderValue} required for this coupon.`;
        } else if (!statusOk) {
          couponError = "This coupon is not active.";
        } else if (!startOk) {
          couponError = "This coupon is not active yet.";
        } else if (!endOk) {
          couponError = "This coupon has expired.";
        } else if (!scopeOk) {
          couponError = "This coupon is not valid for this restaurant.";
        } else if (!usageOk) {
          couponError = "This coupon has reached its usage limit.";
        } else if (!perUserOk) {
          couponError = "You have already used this coupon the maximum number of times.";
        } else if (!firstOrderOk) {
          couponError = "This coupon is only for first-time customers.";
        } else {
          couponError = "Coupon not applicable.";
        }
      }
    } else {
      couponError = "Invalid or expired coupon code.";
    }
  }

  const couponDiscount = discount;
  const totalDiscount = couponDiscount;
  const deliveryTip = Math.max(0, Number(dto.deliveryTip ?? dto.pricing?.deliveryTip ?? 0));
  const totalBeforeDiscount = subtotal + deliveryFee + tax + platformFee + packagingFee + deliveryTip;
  const orderTotal = Math.max(0, totalBeforeDiscount - totalDiscount);

  // Referral money: always quoted so the cart can offer it, taken off only when the customer asks
  const referral = await getReferralQuote(userId, orderTotal);
  const referralUsed = dto.useReferral ? referral.usable : 0;
  const total = Math.round((orderTotal - referralUsed) * 100) / 100;

  return {
    pricing: {
      subtotal,
      tax,
      taxBreakdown: {
        itemTax,
        deliveryTax,
        platformTax,
        packagingTax
      },
      packagingFee,
      deliveryFee,
      deliveryFeeBreakdown: deliveryFeeBreakdown || undefined,
      freeDeliveryUpTo: Number.isFinite(freeUpTo) ? freeUpTo : undefined,
      platformFee,
      deliveryTip,
      discount: totalDiscount,
      itemDiscount: itemDiscountTotal > 0 ? itemDiscountTotal : undefined,
      couponDiscount: couponDiscount > 0 ? couponDiscount : undefined,
      referral,
      referralUsed,
      total,
      currency: "INR",
      couponCode: appliedCoupon?.code || codeRaw || null,
      appliedCoupon,
      couponError,
      // Lets the cart show both prices and the saving for paying online.
      paymentMethod: dto.paymentMethod || null,
      prepaidSubtotal: sumLineTotals(items, 'prepaidPrice'),
      codSubtotal: sumLineTotals(items, 'codPrice'),
      items: items.map((it) => ({
        itemId: it.itemId,
        variantId: it.variantId || null,
        price: it.price,
        prepaidPrice: it.prepaidPrice,
        codPrice: it.codPrice,
        quantity: Number(it.quantity) || 1,
      })),
    },
  };
}
