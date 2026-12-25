import mongoose from 'mongoose';
import { Order } from '../models/Order.js';
import { Offer } from '../models/Offer.js';
import { User } from '../models/User.js';
import { findNearestOnlineRiders, RIDER_META_PREFIX, RIDER_ORDERS_PREFIX } from './riderLocationService.js';
import { computeZoneSurgeMultiplier, selectBestRider } from './dispatchScoring.js';
import { enqueueOrderDispatch } from '../queues/dispatchQueue.js';
import { getRedis } from '../config/redis.js';
import { estimateEta } from '../utils/geo.js';
import { Errors } from '../utils/errors.js';

export const OFFER_TIMEOUT_MS = 30_000;
const MAX_DISPATCH_ATTEMPTS = 15;

export async function processDispatchJob({ orderId, attempt = 1 }) {
  const order = await Order.findById(orderId);
  if (!order) return { skipped: true, reason: 'ORDER_NOT_FOUND' };
  if (order.status !== 'READY' || order.riderId !== null) {
    return { skipped: true, reason: 'ORDER_NOT_DISPATCHABLE', status: order.status };
  }

  const now = new Date();

  // Expire any stale pending offers for this order
  await Offer.updateMany(
    { orderId: order._id, status: 'PENDING', expiresAt: { $lte: now } },
    { $set: { status: 'EXPIRED', respondedAt: now } }
  );

  // Find riders already offered this order so we cascade to the next rider
  const previousOffers = await Offer.find({ orderId: order._id }).select('riderId');
  const triedRiderIds = new Set(previousOffers.map((o) => o.riderId.toString()));

  // Avoid piling multiple pending offers onto the same rider beyond their remaining capacity
  const activePendingOffers = await Offer.find({
    status: 'PENDING',
    expiresAt: { $gt: now },
  }).select('riderId');
  const pendingCountByRider = new Map();
  for (const po of activePendingOffers) {
    const rid = po.riderId.toString();
    pendingCountByRider.set(rid, (pendingCountByRider.get(rid) || 0) + 1);
  }

  const candidates = await findNearestOnlineRiders({
    lat: order.restaurantLocation.lat,
    lng: order.restaurantLocation.lng,
    radiusKm: 15,
    count: 100,
  });

  const availableCandidates = candidates.filter((c) => {
    if (triedRiderIds.has(c.riderId)) return false;
    const pendingForRider = pendingCountByRider.get(c.riderId) || 0;
    return c.activeOrders + pendingForRider < c.capacity;
  });

  // Surge-aware demand/supply calculation
  const readyUnassignedCount = await Order.countDocuments({
    status: 'READY',
    riderId: null,
  });
  const surgeMultiplier = computeZoneSurgeMultiplier({
    readyOrdersCount: readyUnassignedCount,
    availableRidersCount: candidates.length,
  });

  if (surgeMultiplier !== order.surgeMultiplier) {
    await Order.updateOne({ _id: order._id }, { $set: { surgeMultiplier } });
  }

  // Load active orders for riders with activeOrders === 1 to evaluate 2-order route batching
  const batchCandidateIds = candidates
    .filter((c) => !triedRiderIds.has(c.riderId) && c.activeOrders === 1 && c.capacity >= 2)
    .map((c) => c.riderId);

  const activeOrdersByRider = new Map();
  if (batchCandidateIds.length > 0) {
    const activeOrders = await Order.find({
      riderId: { $in: batchCandidateIds },
      status: { $in: ['READY', 'PICKED_UP'] },
    }).select('riderId restaurantLocation deliveryLocation');
    for (const ao of activeOrders) {
      activeOrdersByRider.set(ao.riderId.toString(), ao);
    }
  }

  const nextCandidate = selectBestRider({
    candidates: availableCandidates,
    triedRiderIds,
    orderRestaurant: order.restaurantLocation,
    orderDelivery: order.deliveryLocation,
    activeOrdersByRider,
    surgeMultiplier,
  });

  if (!nextCandidate) {
    if (attempt < MAX_DISPATCH_ATTEMPTS) {
      await enqueueOrderDispatch(order._id, attempt + 1, 5000);
      return { requeued: true, attempt: attempt + 1, reason: 'NO_AVAILABLE_RIDERS' };
    }
    return { exhausted: true, attempt };
  }

  const expiresAt = new Date(Date.now() + OFFER_TIMEOUT_MS);
  const offer = await Offer.create({
    orderId: order._id,
    riderId: nextCandidate.riderId,
    status: 'PENDING',
    attempt,
    expiresAt,
  });

  // Schedule cascade check after 30s timeout
  if (attempt < MAX_DISPATCH_ATTEMPTS) {
    await enqueueOrderDispatch(order._id, attempt + 1, OFFER_TIMEOUT_MS);
  }

  return {
    offered: true,
    offerId: offer._id.toString(),
    riderId: nextCandidate.riderId,
    attempt,
    expiresAt,
  };
}

export async function acceptOffer({ riderId, offerId }) {
  if (!mongoose.Types.ObjectId.isValid(riderId) || !mongoose.Types.ObjectId.isValid(offerId)) {
    throw Errors.badRequest('Invalid riderId or offerId', null, 'INVALID_ID');
  }

  const now = new Date();

  // Step 1: Atomically claim the PENDING, non-expired offer for this rider
  const claimedOffer = await Offer.findOneAndUpdate(
    {
      _id: offerId,
      riderId,
      status: 'PENDING',
      expiresAt: { $gt: now },
    },
    {
      $set: { status: 'ACCEPTED', respondedAt: now },
    },
    { new: true }
  );

  if (!claimedOffer) {
    const existing = await Offer.findById(offerId);
    if (!existing) {
      throw Errors.notFound('Offer not found', 'OFFER_NOT_FOUND');
    }
    if (existing.riderId.toString() !== riderId) {
      throw Errors.forbidden('This offer belongs to another rider');
    }
    if (existing.status === 'PENDING' && existing.expiresAt <= now) {
      await Offer.updateOne(
        { _id: offerId, status: 'PENDING' },
        { $set: { status: 'EXPIRED', respondedAt: now } }
      );
      throw Errors.conflict('Offer has expired', { offerId }, 'OFFER_EXPIRED');
    }
    throw Errors.conflict(
      `Offer is no longer pending (status: ${existing.status})`,
      { status: existing.status },
      existing.status === 'EXPIRED' ? 'OFFER_EXPIRED' : 'OFFER_NOT_PENDING'
    );
  }

  // Step 2: Atomically reserve 1 slot of rider capacity (activeOrderCount < capacity)
  const updatedRider = await User.findOneAndUpdate(
    {
      _id: riderId,
      role: 'rider',
      $expr: { $lt: ['$activeOrderCount', '$capacity'] },
    },
    {
      $inc: { activeOrderCount: 1 },
    },
    { new: true }
  );

  if (!updatedRider) {
    await Offer.updateOne(
      { _id: offerId },
      { $set: { status: 'REJECTED', respondedAt: now } }
    );
    throw Errors.conflict(
      'Rider has reached maximum concurrent order capacity',
      null,
      'RIDER_AT_CAPACITY'
    );
  }

  // Step 3: Atomically assign order ONLY IF status is READY and riderId is still null
  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: claimedOffer.orderId,
      status: 'READY',
      riderId: null,
    },
    {
      $set: {
        riderId,
        assignedAt: now,
      },
      $push: {
        timeline: {
          status: 'READY',
          at: now,
          actorId: riderId,
          note: `Assigned to rider ${riderId}`,
        },
      },
    },
    { new: true }
  );

  if (!updatedOrder) {
    // Roll back rider capacity increment because another rider won or order was cancelled
    await User.updateOne(
      { _id: riderId, activeOrderCount: { $gt: 0 } },
      { $inc: { activeOrderCount: -1 } }
    );
    throw Errors.conflict(
      'Order is already assigned or no longer ready for dispatch',
      { orderId: claimedOffer.orderId.toString() },
      'ORDER_ALREADY_ASSIGNED'
    );
  }

  // Step 4: Cancel any other pending offers for this order
  await Offer.updateMany(
    {
      orderId: updatedOrder._id,
      _id: { $ne: claimedOffer._id },
      status: 'PENDING',
    },
    { $set: { status: 'CANCELLED', respondedAt: now } }
  );

  // Step 5: Sync Redis rider activeOrders + publish realtime tracking event
  try {
    const redis = getRedis();
    const riderCoords = updatedRider.location?.coordinates || [0, 0];
    const eta = estimateEta({
      fromLat: riderCoords[1],
      fromLng: riderCoords[0],
      toLat: updatedOrder.restaurantLocation.lat,
      toLng: updatedOrder.restaurantLocation.lng,
    });

    const pipeline = redis.pipeline();
    pipeline.hset(`${RIDER_META_PREFIX}${riderId}`, 'activeOrders', String(updatedRider.activeOrderCount));
    pipeline.sadd(`${RIDER_ORDERS_PREFIX}${riderId}`, updatedOrder._id.toString());
    pipeline.publish(
      `order:track:${updatedOrder._id.toString()}`,
      JSON.stringify({
        type: 'rider_assigned',
        orderId: updatedOrder._id.toString(),
        status: updatedOrder.status,
        riderId,
        location: { lat: riderCoords[1], lng: riderCoords[0] },
        ...eta,
        timestamp: now.toISOString(),
      })
    );
    await pipeline.exec();
  } catch {
    // Non-fatal in isolated tests
  }

  return {
    accepted: true,
    offer_id: claimedOffer._id.toString(),
    order_id: updatedOrder._id.toString(),
    rider_id: riderId,
  };
}
