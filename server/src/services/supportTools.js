import { Order } from '../models/Order.js';
import { Offer } from '../models/Offer.js';
import { getRedis } from '../config/redis.js';
import { HEARTBEAT_KEY_PREFIX, RIDER_META_PREFIX } from './riderLocationService.js';
import { estimateEta } from '../utils/geo.js';

export async function getOrderStatusTool({ orderId }) {
  const order = await Order.findById(orderId);
  if (!order) {
    return { found: false, orderId };
  }
  return {
    found: true,
    orderId: order._id.toString(),
    status: order.status,
    paymentStatus: order.paymentStatus,
    customerId: order.customerId.toString(),
    restaurantId: order.restaurantId.toString(),
    riderId: order.riderId ? order.riderId.toString() : null,
    restaurantLocation: order.restaurantLocation,
    deliveryLocation: order.deliveryLocation,
    createdAt: order.createdAt,
    acceptedAt: order.acceptedAt,
    readyAt: order.readyAt,
    assignedAt: order.assignedAt,
    pickedUpAt: order.pickedUpAt,
    deliveredAt: order.deliveredAt,
    cancelledAt: order.cancelledAt,
    cancelReason: order.cancelReason,
    timeline: order.timeline || [],
  };
}

export async function getDispatchTimelineTool({ orderId }) {
  const offers = await Offer.find({ orderId }).sort({ attempt: 1 });
  return {
    totalOffers: offers.length,
    expiredOffers: offers.filter((o) => o.status === 'EXPIRED').length,
    pendingOffers: offers.filter((o) => o.status === 'PENDING').length,
    acceptedOffers: offers.filter((o) => o.status === 'ACCEPTED').length,
    attempts: offers.map((o) => ({
      offerId: o._id.toString(),
      riderId: o.riderId.toString(),
      status: o.status,
      attempt: o.attempt,
      expiresAt: o.expiresAt,
    })),
  };
}

export async function getRiderLocationTool({ riderId, order }) {
  if (!riderId) {
    return { assigned: false, online: false, location: null, eta: null };
  }

  try {
    const redis = getRedis();
    const [alive, meta] = await Promise.all([
      redis.exists(`${HEARTBEAT_KEY_PREFIX}${riderId}`),
      redis.hgetall(`${RIDER_META_PREFIX}${riderId}`),
    ]);

    const hasCoords = Boolean(meta?.lat && meta?.lng);
    const location = hasCoords
      ? { lat: Number(meta.lat), lng: Number(meta.lng) }
      : null;

    let eta = null;
    if (location && order) {
      const target =
        order.status === 'READY' ? order.restaurantLocation : order.deliveryLocation;
      if (target) {
        eta = estimateEta({
          fromLat: location.lat,
          fromLng: location.lng,
          toLat: target.lat,
          toLng: target.lng,
          speedKmh: meta.speedKmh ? Number(meta.speedKmh) : 25,
        });
      }
    }

    return {
      assigned: true,
      riderId,
      online: alive === 1,
      location,
      eta,
      updatedAt: meta?.updatedAt || null,
    };
  } catch {
    return { assigned: true, riderId, online: false, location: null, eta: null };
  }
}

export function classifyDelayReason({ orderData, dispatchData, riderData, now = new Date() }) {
  const nowMs = now.getTime();
  const minutesSince = (dt) => (dt ? (nowMs - new Date(dt).getTime()) / 60_000 : 0);

  if (orderData.status === 'CANCELLED') {
    return {
      reason: 'ORDER_CANCELLED',
      severity: 'info',
      details: orderData.cancelReason || 'Order was cancelled',
    };
  }

  if (orderData.status === 'DELIVERED') {
    return {
      reason: 'NONE',
      severity: 'info',
      details: 'Order has been delivered',
    };
  }

  if (orderData.status === 'PLACED' && orderData.paymentStatus !== 'PAID') {
    const mins = minutesSince(orderData.createdAt);
    return {
      reason: 'PAYMENT_PENDING',
      severity: mins > 5 ? 'high' : 'low',
      details: `Awaiting payment confirmation (${Math.round(mins)} min since placed)`,
    };
  }

  if (orderData.status === 'ACCEPTED') {
    const mins = minutesSince(orderData.acceptedAt || orderData.createdAt);
    if (mins > 15) {
      return {
        reason: 'RESTAURANT_PREP_DELAY',
        severity: 'high',
        details: `Restaurant has been preparing for ${Math.round(mins)} minutes`,
      };
    }
    return {
      reason: 'NONE',
      severity: 'info',
      details: `Restaurant is preparing the order (${Math.round(mins)} min elapsed)`,
    };
  }

  if (orderData.status === 'READY' && !orderData.riderId) {
    const mins = minutesSince(orderData.readyAt);
    if (dispatchData.expiredOffers > 0 || mins > 2) {
      return {
        reason: 'DISPATCH_CONTENTION',
        severity: 'high',
        details: `Order ready for ${Math.round(mins)} min; ${dispatchData.expiredOffers} offer(s) timed out while finding an available rider`,
      };
    }
    return {
      reason: 'DISPATCH_IN_PROGRESS',
      severity: 'medium',
      details: 'Order is ready and currently being offered to nearby riders',
    };
  }

  if ((orderData.status === 'READY' || orderData.status === 'PICKED_UP') && orderData.riderId) {
    if (riderData && !riderData.online) {
      return {
        reason: 'RIDER_OFFLINE_OR_SILENT',
        severity: 'high',
        details: 'Assigned rider has not sent a location ping in the last 60 seconds',
      };
    }

    const transitMins = minutesSince(orderData.pickedUpAt || orderData.assignedAt);
    if (transitMins > 25) {
      return {
        reason: 'TRANSIT_DELAY',
        severity: 'high',
        details: `Rider has been en route for ${Math.round(transitMins)} minutes`,
      };
    }

    return {
      reason: 'NONE',
      severity: 'info',
      details:
        orderData.status === 'READY'
          ? 'Rider is on the way to the restaurant for pickup'
          : 'Rider is en route to the delivery address',
    };
  }

  return {
    reason: 'NONE',
    severity: 'info',
    details: `Order is currently ${orderData.status}`,
  };
}
