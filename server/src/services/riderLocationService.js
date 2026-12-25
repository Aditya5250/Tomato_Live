import { getRedis } from '../config/redis.js';
import { User } from '../models/User.js';
import { Order } from '../models/Order.js';
import { estimateEta } from '../utils/geo.js';

export const RIDERS_GEO_KEY = 'riders:geo';
export const HEARTBEAT_TTL_SECONDS = 60;
export const HEARTBEAT_KEY_PREFIX = 'rider:heartbeat:';
export const RIDER_META_PREFIX = 'rider:meta:';
export const RIDER_ORDERS_PREFIX = 'rider:orders:';

export async function updateRiderLocation({ riderId, lat, lng, speedKmh = 25 }) {
  const redis = getRedis();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const pipeline = redis.pipeline();
  pipeline.geoadd(RIDERS_GEO_KEY, lng, lat, riderId);
  pipeline.set(`${HEARTBEAT_KEY_PREFIX}${riderId}`, String(now), 'EX', HEARTBEAT_TTL_SECONDS);
  pipeline.hset(`${RIDER_META_PREFIX}${riderId}`, {
    lat: String(lat),
    lng: String(lng),
    speedKmh: String(speedKmh),
    updatedAt: nowIso,
  });
  await pipeline.exec();

  // Lazy MongoDB sync (at most once every ~30s per rider, or non-blocking)
  const syncKey = `rider:dbsync:${riderId}`;
  const shouldSync = await redis.set(syncKey, '1', 'EX', 30, 'NX');
  if (shouldSync) {
    User.updateOne(
      { _id: riderId, role: 'rider' },
      {
        $set: {
          isOnline: true,
          lastSeenAt: new Date(now),
          location: { type: 'Point', coordinates: [lng, lat] },
        },
      }
    ).catch(() => {});
  }

  // Fan out live location + ETA to any active orders assigned to this rider
  const activeOrderIds = await redis.smembers(`${RIDER_ORDERS_PREFIX}${riderId}`);
  if (activeOrderIds.length > 0) {
    const orders = await Order.find({
      _id: { $in: activeOrderIds },
      status: { $in: ['READY', 'PICKED_UP'] },
    }).select('_id status restaurantLocation deliveryLocation');

    const pubPipeline = redis.pipeline();
    for (const order of orders) {
      const target =
        order.status === 'READY' ? order.restaurantLocation : order.deliveryLocation;
      const eta = estimateEta({
        fromLat: lat,
        fromLng: lng,
        toLat: target.lat,
        toLng: target.lng,
        speedKmh,
      });

      pubPipeline.publish(
        `order:track:${order._id.toString()}`,
        JSON.stringify({
          type: 'location_update',
          orderId: order._id.toString(),
          status: order.status,
          riderId,
          location: { lat, lng },
          ...eta,
          timestamp: nowIso,
        })
      );
    }
    await pubPipeline.exec();
  }

  return { riderId, lat, lng, online: true, ttlSeconds: HEARTBEAT_TTL_SECONDS };
}

export async function findNearestOnlineRiders({
  lat,
  lng,
  radiusKm = 8,
  count = 25,
}) {
  const redis = getRedis();

  // GEOSEARCH key FROMLONLAT lng lat BYRADIUS radiusKm km WITHDIST ASC COUNT count
  const rawResults = await redis.geosearch(
    RIDERS_GEO_KEY,
    'FROMLONLAT',
    lng,
    lat,
    'BYRADIUS',
    radiusKm,
    'km',
    'WITHDIST',
    'ASC',
    'COUNT',
    count
  );

  if (!rawResults || rawResults.length === 0) {
    return [];
  }

  const pipeline = redis.pipeline();
  for (const [riderId] of rawResults) {
    pipeline.exists(`${HEARTBEAT_KEY_PREFIX}${riderId}`);
    pipeline.hgetall(`${RIDER_META_PREFIX}${riderId}`);
  }
  const checks = await pipeline.exec();

  const candidates = [];
  const staleRiderIds = [];

  for (let i = 0; i < rawResults.length; i++) {
    const [riderId, distStr] = rawResults[i];
    const isAlive = checks[i * 2]?.[1] === 1;
    const meta = checks[i * 2 + 1]?.[1] || {};

    if (!isAlive) {
      staleRiderIds.push(riderId);
      continue;
    }

    const capacity = Number(meta.capacity ?? 2);
    const activeOrders = Number(meta.activeOrders ?? 0);

    if (activeOrders < capacity) {
      candidates.push({
        riderId,
        distanceKm: Number(distStr),
        capacity,
        activeOrders,
        lat: meta.lat ? Number(meta.lat) : null,
        lng: meta.lng ? Number(meta.lng) : null,
      });
    }
  }

  // Lazy prune offline riders (>60s silent) from GEO index
  if (staleRiderIds.length > 0) {
    redis.zrem(RIDERS_GEO_KEY, ...staleRiderIds).catch(() => {});
    User.updateMany(
      { _id: { $in: staleRiderIds } },
      { $set: { isOnline: false } }
    ).catch(() => {});
  }

  return candidates;
}

export async function sweepOfflineRiders() {
  const cutoff = new Date(Date.now() - HEARTBEAT_TTL_SECONDS * 1000);
  const staleRiders = await User.find({
    role: 'rider',
    isOnline: true,
    lastSeenAt: { $lt: cutoff },
  }).select('_id');

  if (staleRiders.length === 0) return 0;

  const ids = staleRiders.map((r) => r._id.toString());
  await User.updateMany({ _id: { $in: ids } }, { $set: { isOnline: false } });
  try {
    await getRedis().zrem(RIDERS_GEO_KEY, ...ids);
  } catch {
    // Non-fatal
  }
  return ids.length;
}
