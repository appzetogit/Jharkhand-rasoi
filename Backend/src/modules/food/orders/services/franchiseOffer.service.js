import mongoose from 'mongoose';
import { FoodOrder } from '../models/order.model.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { addOrderJob } from '../../../../queues/producers/order.producer.js';
import { logger } from '../../../../utils/logger.js';
import { publishDeliveryOfferToFirebase, removeDeliveryOffersForPartners } from './order-dispatch.firebase.js';
import {
  buildDeliverySocketPayload,
  enqueueOrderEvent,
  notifyOwnerSafely,
  notifyOwnersUrgentlySafely,
} from './order.helpers.js';

/**
 * A franchise-own order is OFFERED to the one rider the outlet picked: dispatch.status is 'assigned'
 * until that rider accepts ('accepted'). If they reject it or do not answer in time it goes back to
 * 'unassigned' and the outlet is asked to assign again.
 */
export const FRANCHISE_OFFER_SECONDS = 60;
// The app closes its popup at 60s and reports it; the server timeout covers a closed app.
const SERVER_TIMEOUT_GRACE_MS = 5000;

const idOf = (value) => String(value?._id || value || '');

/** Is this order waiting for a franchise rider to accept? (optionally: this rider) */
export function isFranchiseOfferPending(order, riderId = null) {
  return (
    order?.dispatch?.mode === 'franchise_own' &&
    order?.dispatch?.status === 'assigned' &&
    (!riderId || idOf(order.dispatch.deliveryPartnerId) === String(riderId))
  );
}

/** Seconds the rider still has to answer. Undefined when the order is not a pending franchise offer. */
export function getOfferSecondsLeft(order, riderId) {
  if (!isFranchiseOfferPending(order, riderId)) return undefined;
  const assignedAt = new Date(order.dispatch.assignedAt || 0).getTime();
  return Math.max(0, Math.min(FRANCHISE_OFFER_SECONDS, Math.ceil(FRANCHISE_OFFER_SECONDS - (Date.now() - assignedAt) / 1000)));
}

/** Ring the chosen rider: same socket events, Firebase offer and ringing push as a platform offer. */
export async function sendFranchiseOffer(orderId, riderId) {
  const order = await FoodOrder.findById(orderId).populate(['restaurantId', 'userId']);
  if (!isFranchiseOfferPending(order, riderId)) return;

  const orderMongoId = order._id.toString();
  const orderLabel = order.order_id || orderMongoId;
  const assignedAt = new Date(order.dispatch.assignedAt).getTime();

  // Timer first, so an offer can never hang even if a notification below fails
  try {
    await addOrderJob(
      { action: 'FRANCHISE_OFFER_TIMEOUT', orderMongoId, orderId: orderMongoId, partnerId: String(riderId), assignedAt },
      { delay: FRANCHISE_OFFER_SECONDS * 1000 + SERVER_TIMEOUT_GRACE_MS, jobId: `franchise-offer-${orderMongoId}-${assignedAt}` },
    );
  } catch (error) {
    logger.error(`[FranchiseOffer] timeout job failed for ${orderMongoId}: ${error?.message || error}`);
  }

  const payload = {
    ...buildDeliverySocketPayload(order, order.restaurantId),
    offeredAt: assignedAt,
    offerSecondsLeft: FRANCHISE_OFFER_SECONDS,
  };
  try {
    const target = getIO()?.to(rooms.delivery(riderId));
    target?.emit('new_order_available', payload);
    target?.emit('play_notification_sound', payload);
    target?.emit('new_order', payload);
  } catch (error) {
    logger.warn(`[FranchiseOffer] offer socket failed: ${error?.message || error}`);
  }

  void publishDeliveryOfferToFirebase(riderId, orderMongoId, payload);
  await notifyOwnersUrgentlySafely([{ ownerType: 'DELIVERY_PARTNER', ownerId: riderId }], {
    title: '🚴 New Order For You!',
    body: `Order #${orderLabel} from your outlet is waiting. Open the app to accept it.`,
    sound: 'default',
    androidChannelId: 'new_orders',
    androidSound: 'alert',
    data: {
      type: 'new_order',
      orderId: orderMongoId,
      orderMongoId,
      link: '/food/delivery/feed',
      targetUrl: '/food/delivery/feed',
    },
  });
}

/** Close the popup and stop the ring on a rider's phone. `claimedBy` tells the app why. */
export function dismissFranchiseOffer(orderId, riderId, claimedBy) {
  const orderMongoId = String(orderId);
  try {
    getIO()?.to(rooms.delivery(riderId)).emit('order_claimed', { orderId: orderMongoId, orderMongoId, claimedBy });
  } catch (error) {
    logger.warn(`[FranchiseOffer] dismiss socket failed: ${error?.message || error}`);
  }
  void removeDeliveryOffersForPartners([String(riderId)], orderMongoId);
}

/** The order was cancelled while the rider had not answered yet: stop their ring. */
export function dismissOfferOnCancel(order) {
  if (isFranchiseOfferPending(order)) {
    dismissFranchiseOffer(order._id, idOf(order.dispatch.deliveryPartnerId), 'cancelled');
  }
}

/**
 * The rider rejected the offer, or did not answer in time: free the order and tell the outlet.
 * Conditional write, so it can never undo an accept or a newer assignment.
 * @returns {Promise<boolean>} true when this call released the offer
 */
export async function releaseFranchiseOffer(orderId, riderId, { outcome, assignedAt = null }) {
  const partnerId = new mongoose.Types.ObjectId(String(riderId));
  const timedOut = outcome === 'timeout';
  const order = await FoodOrder.findOneAndUpdate(
    {
      _id: orderId,
      'dispatch.mode': 'franchise_own',
      'dispatch.status': 'assigned',
      'dispatch.deliveryPartnerId': partnerId,
      ...(assignedAt ? { 'dispatch.assignedAt': new Date(assignedAt) } : {}),
    },
    {
      $set: {
        'dispatch.status': 'unassigned',
        'dispatch.deliveryPartnerId': null,
        'dispatch.offeredTo': [{ partnerId, at: new Date(), action: timedOut ? 'timeout' : 'rejected' }],
      },
      $unset: { 'dispatch.assignedAt': '', 'dispatch.acceptedAt': '' },
      $push: {
        statusHistory: {
          at: new Date(),
          byRole: timedOut ? 'SYSTEM' : 'DELIVERY_PARTNER',
          byId: timedOut ? undefined : partnerId,
          from: 'assigned',
          to: 'unassigned',
          note: timedOut ? 'Franchise rider did not answer the offer in time' : 'Franchise rider did not accept the offer',
        },
      },
    },
    { new: true },
  ).lean();
  if (!order) return false;

  const orderMongoId = order._id.toString();
  // A rider who tapped Reject has already closed the popup themselves
  if (timedOut) dismissFranchiseOffer(orderMongoId, riderId, 'offer_expired');
  else void removeDeliveryOffersForPartners([String(riderId)], orderMongoId);

  // Nothing to reassign when the order has already been cancelled
  if (['confirmed', 'preparing', 'ready_for_pickup'].includes(order.orderStatus)) {
    try {
      getIO()?.to(rooms.restaurant(order.restaurantId)).emit('order_status_update', {
        orderMongoId,
        orderId: orderMongoId,
        orderStatus: order.orderStatus,
        dispatchStatus: 'unassigned',
      });
    } catch (error) {
      logger.warn(`[FranchiseOffer] outlet socket failed: ${error?.message || error}`);
    }
    void notifyOwnerSafely(
      { ownerType: 'RESTAURANT', ownerId: order.restaurantId },
      {
        title: 'Rider did not accept',
        body: `Your rider did not accept Order #${order.order_id || orderMongoId}. Please assign a delivery partner again.`,
        data: { type: 'delivery_rejected', orderId: orderMongoId, orderMongoId, link: '/food/restaurant/orders' },
      },
    );
  }

  enqueueOrderEvent('delivery_rejected', { orderMongoId, orderId: orderMongoId, deliveryPartnerId: String(riderId) });
  logger.info(`[FranchiseOffer] Order ${orderMongoId} released by rider ${riderId} (${outcome})`);
  return true;
}
