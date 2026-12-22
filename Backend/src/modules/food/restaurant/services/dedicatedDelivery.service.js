import mongoose from 'mongoose';
import { FoodDeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { FoodRestaurant } from '../models/restaurant.model.js';
import { FoodOrder } from '../../orders/models/order.model.js';
import { ACTIVE_DELIVERY_ORDER_STATUSES, getDeliveryPartnerOrderCapacity } from '../../delivery/services/deliveryMultiOrderSettings.service.js';
import * as foodTransactionService from '../../orders/services/foodTransaction.service.js';
import { getCurrentTripDelivery } from '../../orders/services/order-delivery.service.js';
import {
  buildOrderIdentityFilter,
  enqueueOrderEvent,
  normalizeOrderForClient,
  notifyOwnerSafely,
} from '../../orders/services/order.helpers.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { getFirebaseDB } from '../../../../config/firebase.js';
import { fetchPolyline } from '../../orders/utils/googleMaps.js';
import { ValidationError, NotFoundError } from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';

/** A franchise can hand an order to (or take it back from) its own rider only before pickup. */
const FRANCHISE_ASSIGNABLE_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup'];

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.slice(-10);
}

/**
 * True when new orders of this restaurant should go to its own riders (franchise_own mode):
 * it is a franchise, admin has switched own delivery ON, and it has at least one approved rider.
 * Otherwise orders use normal platform delivery.
 */
export async function isFranchiseOwnDeliveryActive(restaurantId) {
  if (!restaurantId || !mongoose.Types.ObjectId.isValid(String(restaurantId))) return false;
  const restaurant = await FoodRestaurant.findById(restaurantId)
    .select('restaurantType deliverySettings.franchiseOwnDelivery')
    .lean();
  if (restaurant?.restaurantType !== 'franchise' || restaurant?.deliverySettings?.franchiseOwnDelivery !== true) {
    return false;
  }
  const riderCount = await FoodDeliveryPartner.countDocuments({
    restaurantId: new mongoose.Types.ObjectId(String(restaurantId)),
    status: 'approved',
  });
  return riderCount > 0;
}

/**
 * Get dedicated delivery partners and settings for a restaurant/franchise.
 */
export async function getDedicatedDeliveryOverview(restaurantId) {
  if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
    throw new ValidationError('Invalid restaurant ID');
  }

  const [restaurant, riders] = await Promise.all([
    FoodRestaurant.findById(restaurantId).select('deliverySettings restaurantName restaurantType').lean(),
    FoodDeliveryPartner.find({
      restaurantId: new mongoose.Types.ObjectId(restaurantId),
    })
      .select('name phone vehicleType vehicleNumber availabilityStatus status rating totalRatings createdAt lastLat lastLng lastLocationAt')
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  if (!restaurant) {
    throw new NotFoundError('Restaurant not found');
  }

  // How many orders each rider is carrying right now (shown when the franchise picks a rider)
  const activeRows = riders.length
    ? await FoodOrder.aggregate([
        {
          $match: {
            'dispatch.deliveryPartnerId': { $in: riders.map((r) => r._id) },
            'dispatch.status': 'accepted',
            orderStatus: { $in: ACTIVE_DELIVERY_ORDER_STATUSES },
          },
        },
        { $group: { _id: '$dispatch.deliveryPartnerId', count: { $sum: 1 } } },
      ])
    : [];
  const activeByRider = new Map(activeRows.map((row) => [String(row._id), row.count]));
  const ridersWithLoad = riders.map((r) => ({ ...r, activeOrders: activeByRider.get(String(r._id)) || 0 }));

  const isFranchise = restaurant.restaurantType === 'franchise';
  const franchiseOwnDelivery = isFranchise && restaurant.deliverySettings?.franchiseOwnDelivery === true;
  const approvedCount = riders.filter((r) => r.status === 'approved').length;

  const deliverySettings = {
    hasDedicatedDelivery: Boolean(riders.length > 0),
    openForPublicDelivery: restaurant.deliverySettings?.openForPublicDelivery !== false, // default true
    franchiseOwnDelivery,
    // What new orders actually use right now
    ownDeliveryActive: franchiseOwnDelivery && approvedCount > 0,
  };

  const onlineCount = riders.filter((r) => r.availabilityStatus === 'online').length;

  return {
    restaurantType: restaurant.restaurantType || 'independent',
    isFranchise,
    deliverySettings,
    riders: ridersWithLoad,
    totalRiders: riders.length,
    onlineRiders: onlineCount,
  };
}

/**
 * Add or link a dedicated delivery partner to a restaurant/franchise.
 */
export async function addDedicatedRider(restaurantId, data = {}) {
  if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
    throw new ValidationError('Invalid restaurant ID');
  }

  const name = String(data.name || '').trim();
  const rawPhone = String(data.phone || '').trim();
  const phone = normalizePhone(rawPhone);

  if (!name) throw new ValidationError('Rider name is required');
  if (!phone || phone.length !== 10) throw new ValidationError('A valid 10-digit mobile number is required');

  const owner = await FoodRestaurant.findById(restaurantId).select('restaurantType').lean();
  if (owner?.restaurantType !== 'franchise') {
    throw new ValidationError('Only franchise outlets can register their own delivery partners');
  }

  const vehicleType = String(data.vehicleType || 'Bike').trim();
  const vehicleNumber = String(data.vehicleNumber || '').trim().toUpperCase();

  // Check if delivery partner already exists with this phone
  let partner = await FoodDeliveryPartner.findOne({ phone });

  if (partner) {
    if (partner.restaurantId && String(partner.restaurantId) !== String(restaurantId)) {
      throw new ValidationError('This delivery partner is already assigned to another restaurant');
    }

    // A rider already approved for this outlet stays approved; anyone newly linked waits for admin approval.
    const alreadyApprovedHere =
      partner.status === 'approved' && partner.restaurantId && String(partner.restaurantId) === String(restaurantId);

    partner.name = name || partner.name;
    partner.restaurantId = new mongoose.Types.ObjectId(restaurantId);
    partner.partnerType = 'dedicated';
    if (!alreadyApprovedHere) {
      partner.status = 'pending';
      partner.approvedAt = null;
      partner.rejectedAt = undefined;
      partner.rejectionReason = undefined;
    }
    if (vehicleType) partner.vehicleType = vehicleType;
    if (vehicleNumber) partner.vehicleNumber = vehicleNumber;
    await partner.save();

    logger.info(`[DedicatedRider] Linked existing rider ${partner._id} (${phone}) to restaurant ${restaurantId}`);
  } else {
    partner = await FoodDeliveryPartner.create({
      name,
      phone,
      countryCode: '+91',
      vehicleType,
      vehicleNumber: vehicleNumber || undefined,
      restaurantId: new mongoose.Types.ObjectId(restaurantId),
      partnerType: 'dedicated',
      status: 'pending', // admin approves from Delivery Partners > Join Request
      availabilityStatus: 'offline',
    });

    logger.info(`[DedicatedRider] Created new dedicated rider ${partner._id} (${phone}) for restaurant ${restaurantId}`);
  }

  // Update restaurant deliverySettings
  await FoodRestaurant.findByIdAndUpdate(restaurantId, {
    $set: { 'deliverySettings.hasDedicatedDelivery': true },
  });

  return partner.toObject();
}

/**
 * Remove / unlink dedicated delivery partner from restaurant.
 */
export async function removeDedicatedRider(restaurantId, riderId) {
  if (!mongoose.Types.ObjectId.isValid(restaurantId) || !mongoose.Types.ObjectId.isValid(riderId)) {
    throw new ValidationError('Invalid IDs provided');
  }

  const carrying = await FoodOrder.countDocuments({
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
    'dispatch.deliveryPartnerId': new mongoose.Types.ObjectId(riderId),
    'dispatch.status': 'accepted',
    orderStatus: { $in: ACTIVE_DELIVERY_ORDER_STATUSES },
  });
  if (carrying > 0) {
    throw new ValidationError('This rider is carrying your orders. Unassign or finish them before removing the rider.');
  }

  const rider = await FoodDeliveryPartner.findOneAndUpdate(
    {
      _id: new mongoose.Types.ObjectId(riderId),
      restaurantId: new mongoose.Types.ObjectId(restaurantId),
    },
    {
      $set: {
        restaurantId: null,
        partnerType: 'platform',
      },
    },
    { new: true }
  );

  if (!rider) {
    throw new NotFoundError('Dedicated rider not found for this restaurant');
  }

  // Check remaining riders
  const remainingCount = await FoodDeliveryPartner.countDocuments({
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
  });

  if (remainingCount === 0) {
    await FoodRestaurant.findByIdAndUpdate(restaurantId, {
      $set: { 'deliverySettings.hasDedicatedDelivery': false },
    });
  }

  logger.info(`[DedicatedRider] Unlinked rider ${riderId} from restaurant ${restaurantId}`);
  return { success: true };
}

/**
 * Update delivery dispatch toggle (Open for all zone riders vs dedicated riders only).
 */
export async function updateDeliveryDispatchToggle(restaurantId, { openForPublicDelivery }) {
  if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
    throw new ValidationError('Invalid restaurant ID');
  }

  const isOpen = Boolean(openForPublicDelivery);

  const updated = await FoodRestaurant.findByIdAndUpdate(
    restaurantId,
    {
      $set: {
        'deliverySettings.openForPublicDelivery': isOpen,
      },
    },
    { new: true }
  ).select('deliverySettings');

  logger.info(`[DedicatedRider] Restaurant ${restaurantId} delivery toggle updated: openForPublicDelivery = ${isOpen}`);
  return updated?.deliverySettings || { openForPublicDelivery: isOpen };
}

async function loadFranchiseOwnOrder(restaurantId, orderId) {
  if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
    throw new ValidationError('Invalid restaurant ID');
  }
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await FoodOrder.findOne({
    ...identity,
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
  });
  if (!order) throw new NotFoundError('Order not found');
  if (order.dispatch?.mode !== 'franchise_own') {
    throw new ValidationError('This order is delivered by platform delivery partners, not your own riders');
  }
  if (!FRANCHISE_ASSIGNABLE_STATUSES.includes(order.orderStatus)) {
    throw new ValidationError('A rider can only be assigned or removed before the order is picked up');
  }
  return order;
}

/** Tell a rider an order was taken off them, so their app drops it. */
function notifyRiderUnassigned(order, riderId) {
  const orderLabel = order.order_id || order._id.toString();
  const payload = {
    orderMongoId: order._id.toString(),
    orderId: order._id.toString(),
    reason: 'unassigned_by_restaurant',
    message: `Order #${orderLabel} was removed from you by the restaurant.`,
  };
  try {
    getIO()?.to(rooms.delivery(riderId)).emit('order_cancelled', payload);
  } catch (error) {
    logger.warn(`[FranchiseDelivery] unassign socket failed: ${error?.message || error}`);
  }
  void notifyOwnerSafely(
    { ownerType: 'DELIVERY_PARTNER', ownerId: riderId },
    {
      title: 'Order removed',
      body: payload.message,
      data: { type: 'order_unassigned', orderId: order._id.toString(), orderMongoId: order._id.toString() },
    },
  );
}

/** Same Firebase tracking node a rider gets on accept, so the customer sees the route. */
async function initTrackingNode(order, restaurantId) {
  try {
    const restLoc = (await FoodRestaurant.findById(restaurantId).select('location').lean())?.location?.coordinates;
    const userLoc = order.deliveryAddress?.location?.coordinates;
    const db = getFirebaseDB();
    if (!db || !restLoc?.[0] || !userLoc?.[0]) return;
    const polyline = await fetchPolyline(
      { lat: restLoc[1], lng: restLoc[0] },
      { lat: userLoc[1], lng: userLoc[0] },
    );
    await db.ref(`active_orders/${order._id.toString()}`).set({
      polyline,
      lat: restLoc[1],
      lng: restLoc[0],
      boy_lat: restLoc[1],
      boy_lng: restLoc[0],
      restaurant_lat: restLoc[1],
      restaurant_lng: restLoc[0],
      customer_lat: userLoc[1],
      customer_lng: userLoc[0],
      status: 'accepted',
      last_updated: Date.now(),
    });
  } catch (error) {
    logger.error(`[FranchiseDelivery] tracking init failed for ${order._id}: ${error?.message || error}`);
  }
}

/**
 * Franchise hands an order to one of its own riders (or swaps the rider).
 * The order goes straight to "accepted" for that rider; no offer popup, no other riders involved.
 */
export async function assignOwnRiderToOrder(restaurantId, orderId, riderId) {
  if (!riderId || !mongoose.Types.ObjectId.isValid(riderId)) {
    throw new ValidationError('Select a delivery partner');
  }
  const order = await loadFranchiseOwnOrder(restaurantId, orderId);
  const riderObjectId = new mongoose.Types.ObjectId(riderId);

  const rider = await FoodDeliveryPartner.findOne({
    _id: riderObjectId,
    restaurantId: new mongoose.Types.ObjectId(restaurantId),
    status: 'approved',
  })
    .select('name phone availabilityStatus')
    .lean();
  if (!rider) throw new ValidationError('This delivery partner is not one of your approved riders');

  const previousRiderId =
    order.dispatch?.status === 'accepted' && order.dispatch?.deliveryPartnerId
      ? String(order.dispatch.deliveryPartnerId)
      : null;
  if (previousRiderId === String(riderId)) {
    return normalizeOrderForClient(order);
  }

  const capacity = await getDeliveryPartnerOrderCapacity(riderObjectId);
  if (!capacity.canAcceptMore) {
    throw new ValidationError(
      `${rider.name || 'This rider'} is already carrying ${capacity.activeOrderCount} order(s), the maximum allowed`,
    );
  }

  // Conditional write: fails if the order was picked up or reassigned since we read it
  const now = new Date();
  const written = await FoodOrder.updateOne(
    {
      _id: order._id,
      'dispatch.mode': 'franchise_own',
      orderStatus: { $in: FRANCHISE_ASSIGNABLE_STATUSES },
      'dispatch.deliveryPartnerId': previousRiderId ? new mongoose.Types.ObjectId(previousRiderId) : null,
    },
    {
      $set: {
        'dispatch.status': 'accepted',
        'dispatch.deliveryPartnerId': riderObjectId,
        'dispatch.assignedAt': now,
        'dispatch.acceptedAt': now,
      },
      $push: {
        statusHistory: {
          at: now,
          byRole: 'RESTAURANT',
          byId: new mongoose.Types.ObjectId(restaurantId),
          from: previousRiderId ? 'accepted' : 'unassigned',
          to: 'accepted',
          note: previousRiderId
            ? `Franchise reassigned order to own rider ${rider.name || riderId}`
            : `Franchise assigned order to own rider ${rider.name || riderId}`,
        },
      },
    },
  );
  if (!written.modifiedCount) {
    throw new ValidationError('This order changed just now (picked up or reassigned). Refresh and try again.');
  }
  order.dispatch.status = 'accepted';
  order.dispatch.deliveryPartnerId = riderObjectId;

  logger.info(`[FranchiseDelivery] Order ${order._id} assigned to rider ${riderId} by restaurant ${restaurantId} (previous=${previousRiderId || 'none'})`);

  if (previousRiderId) notifyRiderUnassigned(order, previousRiderId);

  void (async () => {
    await initTrackingNode(order, restaurantId);
    try {
      await foodTransactionService.updateTransactionRider(order._id, riderObjectId);
    } catch (error) {
      logger.error(`[FranchiseDelivery] transaction rider update failed for ${order._id}: ${error?.message || error}`);
    }

    const orderLabel = order.order_id || order._id.toString();
    try {
      const io = getIO();
      if (io) {
        const statusPayload = {
          orderMongoId: order._id.toString(),
          orderId: order._id.toString(),
          orderStatus: order.orderStatus,
          dispatchStatus: order.dispatch?.status,
        };
        io.to(rooms.restaurant(restaurantId)).emit('order_status_update', statusPayload);
        io.to(rooms.user(order.userId)).emit('order_status_update', statusPayload);
        // Puts the order straight onto the rider's trip screen (same event as a reconnect resync)
        const trip = await getCurrentTripDelivery(riderId);
        if (trip) io.to(rooms.delivery(riderId)).emit('active_order', trip);
      }
    } catch (error) {
      logger.warn(`[FranchiseDelivery] assign socket failed: ${error?.message || error}`);
    }

    await notifyOwnerSafely(
      { ownerType: 'DELIVERY_PARTNER', ownerId: riderId },
      {
        title: 'New order assigned',
        body: `Order #${orderLabel} has been assigned to you by your outlet.`,
        sound: 'default',
        data: { type: 'delivery_accepted', orderId: order._id.toString(), orderMongoId: order._id.toString() },
      },
    );
    await notifyOwnerSafely(
      { ownerType: 'USER', ownerId: order.userId },
      {
        title: 'Delivery partner assigned',
        body: `A delivery partner has been assigned to Order #${orderLabel}.`,
        data: {
          type: 'delivery_accepted',
          orderId: order._id.toString(),
          orderMongoId: order._id.toString(),
          dispatchStatus: 'accepted',
          link: '/food/user/orders',
        },
      },
    );
  })();

  enqueueOrderEvent('delivery_accepted', {
    orderMongoId: order._id.toString(),
    orderId: order._id.toString(),
    deliveryPartnerId: riderId,
    dispatchStatus: order.dispatch?.status,
    orderStatus: order.orderStatus,
  });

  const populated = await FoodOrder.findById(order._id)
    .populate('dispatch.deliveryPartnerId', 'name phone vehicleNumber vehicleType profilePhoto rating')
    .lean();
  return normalizeOrderForClient(populated || order);
}

/** Franchise takes an order back from its rider (before pickup), so it can be given to someone else. */
export async function unassignOwnRiderFromOrder(restaurantId, orderId) {
  const order = await loadFranchiseOwnOrder(restaurantId, orderId);
  const previousRiderId = order.dispatch?.deliveryPartnerId ? String(order.dispatch.deliveryPartnerId) : null;
  if (!previousRiderId) throw new ValidationError('No delivery partner is assigned to this order');

  // Conditional write: fails if the rider picked the order up (or it was reassigned) since we read it
  const written = await FoodOrder.updateOne(
    {
      _id: order._id,
      'dispatch.mode': 'franchise_own',
      orderStatus: { $in: FRANCHISE_ASSIGNABLE_STATUSES },
      'dispatch.deliveryPartnerId': new mongoose.Types.ObjectId(previousRiderId),
    },
    {
      $set: { 'dispatch.status': 'unassigned', 'dispatch.deliveryPartnerId': null },
      $unset: { 'dispatch.assignedAt': '', 'dispatch.acceptedAt': '' },
      $push: {
        statusHistory: {
          at: new Date(),
          byRole: 'RESTAURANT',
          byId: new mongoose.Types.ObjectId(restaurantId),
          from: 'accepted',
          to: 'unassigned',
          note: 'Franchise removed its rider from the order',
        },
      },
    },
  );
  if (!written.modifiedCount) {
    throw new ValidationError('This order changed just now (picked up or reassigned). Refresh and try again.');
  }
  order.dispatch.status = 'unassigned';
  order.dispatch.deliveryPartnerId = null;

  logger.info(`[FranchiseDelivery] Order ${order._id} unassigned from rider ${previousRiderId} by restaurant ${restaurantId}`);

  notifyRiderUnassigned(order, previousRiderId);
  try {
    getIO()?.to(rooms.restaurant(restaurantId)).emit('order_status_update', {
      orderMongoId: order._id.toString(),
      orderId: order._id.toString(),
      orderStatus: order.orderStatus,
      dispatchStatus: 'unassigned',
    });
  } catch (error) {
    logger.warn(`[FranchiseDelivery] unassign restaurant socket failed: ${error?.message || error}`);
  }

  enqueueOrderEvent('delivery_unassigned', {
    orderMongoId: order._id.toString(),
    orderId: order._id.toString(),
    deliveryPartnerId: previousRiderId,
  });

  return normalizeOrderForClient(order);
}
