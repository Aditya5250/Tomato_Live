import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { User } from '../models/User.js';
import { signToken } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { getRedis } from '../config/redis.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const evalActorsSchema = {
  body: z.object({
    riders: z.number().int().min(0).max(1000).default(0),
    restaurants: z.number().int().min(0).max(500).default(0),
    customers: z.number().int().min(0).max(1000).default(0),
    near: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }),
    rider_capacity: z.number().int().min(1).max(10).default(2),
  }),
};

function jitterCoord(base, maxOffsetDeg = 0.01) {
  return base + (Math.random() * 2 - 1) * maxOffsetDeg;
}

router.post('/actors', validate(evalActorsSchema), async (req, res, next) => {
  if (!env.ENABLE_EVAL_HOOKS) {
    return next(Errors.notFound('Eval hooks are disabled'));
  }

  try {
    const { riders: riderCount, restaurants: restaurantCount, customers: customerCount, near, rider_capacity } =
      req.body;
    const batchId = crypto.randomBytes(4).toString('hex');
    const now = new Date();

    const riderDocs = Array.from({ length: riderCount }, (_, i) => ({
      name: `Eval Rider ${batchId}-${i + 1}`,
      role: 'rider',
      capacity: rider_capacity,
      activeOrderCount: 0,
      isOnline: true,
      lastSeenAt: now,
      location: {
        type: 'Point',
        coordinates: [jitterCoord(near.lng), jitterCoord(near.lat)],
      },
    }));

    const restaurantDocs = Array.from({ length: restaurantCount }, (_, i) => ({
      name: `Eval Restaurant ${batchId}-${i + 1}`,
      role: 'restaurant',
      location: {
        type: 'Point',
        coordinates: [jitterCoord(near.lng, 0.005), jitterCoord(near.lat, 0.005)],
      },
    }));

    const customerDocs = Array.from({ length: customerCount }, (_, i) => ({
      name: `Eval Customer ${batchId}-${i + 1}`,
      role: 'customer',
      location: {
        type: 'Point',
        coordinates: [jitterCoord(near.lng), jitterCoord(near.lat)],
      },
    }));

    const [createdRiders, createdRestaurants, createdCustomers] = await Promise.all([
      riderDocs.length ? User.insertMany(riderDocs) : [],
      restaurantDocs.length ? User.insertMany(restaurantDocs) : [],
      customerDocs.length ? User.insertMany(customerDocs) : [],
    ]);

    // Seed Redis GEO + 60s heartbeat for eval riders if Redis is reachable
    if (createdRiders.length > 0) {
      try {
        const redis = getRedis();
        const pipeline = redis.pipeline();
        for (const r of createdRiders) {
          const [lng, lat] = r.location.coordinates;
          const id = r._id.toString();
          pipeline.geoadd('riders:geo', lng, lat, id);
          pipeline.set(`rider:heartbeat:${id}`, String(Date.now()), 'EX', 60);
          pipeline.hset(`rider:meta:${id}`, {
            capacity: String(r.capacity),
            activeOrders: '0',
          });
        }
        await pipeline.exec();
      } catch {
        // Non-fatal if Redis is not yet connected in isolated unit tests
      }
    }

    return res.status(200).json({
      riders: createdRiders.map((r) => ({
        id: r._id.toString(),
        token: signToken(r),
        capacity: r.capacity,
      })),
      restaurants: createdRestaurants.map((rest) => ({
        id: rest._id.toString(),
        token: signToken(rest),
      })),
      customers: createdCustomers.map((c) => ({
        id: c._id.toString(),
        token: signToken(c),
      })),
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
