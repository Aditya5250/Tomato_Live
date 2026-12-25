import { Router } from 'express';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Order, ORDER_STATUSES } from '../models/Order.js';
import { User } from '../models/User.js';
import { IdempotencyRecord } from '../models/IdempotencyRecord.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { validateOrderTransition } from '../services/orderStateMachine.js';
import { enqueueOrderDispatch } from '../queues/dispatchQueue.js';
import { getRedis } from '../config/redis.js';
import { RIDER_META_PREFIX } from '../services/riderLocationService.js';
import { trackingHub } from '../services/trackingHub.js';
import { estimateEta } from '../utils/geo.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const createOrderSchema = {
  body: z.object({
    restaurantId: z.string().min(1),
    items: z
      .array(
        z.object({
          name: z.string().min(1),
          quantity: z.number().int().min(1),
          price: z.number().min(0),
        })
      )
      .min(1),
    total: z.number().min(0).optional(),
    deliveryLocation: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }),
    notes: z.string().max(500).optional(),
  }),
};

const updateStatusSchema = {
  body: z.object({
    status: z.enum(ORDER_STATUSES),
    reason: z.string().max(300).optional(),
  }),
};

function hashBody(body) {
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

async function publishOrderEvent(order, eventType = 'status_update') {
  try {
    const redis = getRedis();
    await redis.publish(
      `order:track:${order._id.toString()}`,
      JSON.stringify({
        type: eventType,
        orderId: order._id.toString(),
        status: order.status,
        riderId: order.riderId ? order.riderId.toString() : null,
        timestamp: new Date().toISOString(),
      })
    );
  } catch {
    // Non-fatal if Redis is unavailable in isolated tests
  }
}

router.post(
  '/',
  authenticate,
  requireRole('customer', 'admin'),
  validate(createOrderSchema),
  async (req, res, next) => {
    try {
      const idempotencyKey = req.headers['idempotency-key'];
      if (!idempotencyKey || typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
        return next(
          Errors.badRequest(
            'Idempotency-Key header is required',
            { header: 'Idempotency-Key' },
            'IDEMPOTENCY_KEY_REQUIRED'
          )
        );
      }

      const key = idempotencyKey.trim();
      const route = 'POST /api/orders';
      const requestHash = hashBody(req.body);

      const existingRecord = await IdempotencyRecord.findOne({
        key,
        actorId: req.user.id,
        route,
      });

      if (existingRecord) {
        if (existingRecord.requestHash !== requestHash) {
          return next(
            Errors.conflict(
              'Idempotency-Key already used with a different request payload',
              { key },
              'IDEMPOTENCY_KEY_CONFLICT'
            )
          );
        }
        return res.status(existingRecord.statusCode).json(existingRecord.responseBody);
      }

      if (!mongoose.Types.ObjectId.isValid(req.body.restaurantId)) {
        return next(Errors.badRequest('Invalid restaurantId', null, 'INVALID_ID'));
      }

      const restaurant = await User.findOne({
        _id: req.body.restaurantId,
        role: 'restaurant',
      });
      if (!restaurant) {
        return next(Errors.notFound('Restaurant not found', 'RESTAURANT_NOT_FOUND'));
      }

      const computedTotal =
        req.body.total ??
        req.body.items.reduce((sum, item) => sum + item.price * item.quantity, 0);

      const restaurantCoords = restaurant.location?.coordinates || [0, 0];

      const order = await Order.create({
        customerId: req.user.id,
        restaurantId: restaurant._id,
        items: req.body.items,
        total: Math.round(computedTotal * 100) / 100,
        status: 'PLACED',
        paymentStatus: 'PENDING',
        restaurantLocation: {
          lat: restaurantCoords[1],
          lng: restaurantCoords[0],
        },
        deliveryLocation: req.body.deliveryLocation,
        notes: req.body.notes || '',
        timeline: [
          {
            status: 'PLACED',
            at: new Date(),
            actorId: req.user.id,
            note: 'Order placed',
          },
        ],
      });

      const responseBody = order.toPublicJSON();

      try {
        await IdempotencyRecord.create({
          key,
          actorId: req.user.id,
          route,
          requestHash,
          statusCode: 201,
          responseBody,
        });
      } catch (err) {
        if (err?.code === 11000) {
          // Concurrent duplicate request won the race; clean up newly created duplicate order and return winner
          await Order.deleteOne({ _id: order._id });
          const winner = await IdempotencyRecord.findOne({ key, actorId: req.user.id, route });
          if (winner) {
            if (winner.requestHash !== requestHash) {
              return next(
                Errors.conflict(
                  'Idempotency-Key already used with a different request payload',
                  { key },
                  'IDEMPOTENCY_KEY_CONFLICT'
                )
              );
            }
            return res.status(winner.statusCode).json(winner.responseBody);
          }
        }
        throw err;
      }

      return res.status(201).json(responseBody);
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/', authenticate, async (req, res, next) => {
  try {
    const filter = {};
    if (req.user.role === 'customer') filter.customerId = req.user.id;
    else if (req.user.role === 'restaurant') filter.restaurantId = req.user.id;
    else if (req.user.role === 'rider') filter.riderId = req.user.id;

    const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(50);
    return res.status(200).json({
      orders: orders.map((o) => o.toPublicJSON()),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', authenticate, async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return next(Errors.badRequest('Invalid order id', null, 'INVALID_ID'));
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return next(Errors.notFound('Order not found', 'ORDER_NOT_FOUND'));
    }

    const isOwner =
      req.user.role === 'admin' ||
      order.customerId.toString() === req.user.id ||
      order.restaurantId.toString() === req.user.id ||
      (order.riderId && order.riderId.toString() === req.user.id);

    if (!isOwner) {
      return next(Errors.forbidden('You do not have access to this order'));
    }

    return res.status(200).json(order.toPublicJSON());
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/:id/status',
  authenticate,
  validate(updateStatusSchema),
  async (req, res, next) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return next(Errors.badRequest('Invalid order id', null, 'INVALID_ID'));
      }

      const order = await Order.findById(req.params.id);
      if (!order) {
        return next(Errors.notFound('Order not found', 'ORDER_NOT_FOUND'));
      }

      const { status: targetStatus, reason } = req.body;
      validateOrderTransition({ order, targetStatus, actor: req.user });

      const now = new Date();
      const setFields = { status: targetStatus };
      if (targetStatus === 'ACCEPTED') setFields.acceptedAt = now;
      if (targetStatus === 'READY') setFields.readyAt = now;
      if (targetStatus === 'PICKED_UP') setFields.pickedUpAt = now;
      if (targetStatus === 'DELIVERED') setFields.deliveredAt = now;
      if (targetStatus === 'CANCELLED') {
        setFields.cancelledAt = now;
        if (reason) setFields.cancelReason = reason;
      }

      const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: order.status },
        {
          $set: setFields,
          $push: {
            timeline: {
              status: targetStatus,
              at: now,
              actorId: req.user.id,
              note: reason || `Status changed to ${targetStatus}`,
            },
          },
        },
        { new: true }
      );

      if (!updated) {
        return next(
          Errors.conflict(
            'Order status changed concurrently; please retry',
            null,
            'CONCURRENT_STATE_CHANGE'
          )
        );
      }

      // Release rider capacity on terminal status if a rider was assigned
      if ((targetStatus === 'DELIVERED' || targetStatus === 'CANCELLED') && updated.riderId) {
        await User.findOneAndUpdate(
          { _id: updated.riderId, activeOrderCount: { $gt: 0 } },
          { $inc: { activeOrderCount: -1 } }
        );
        try {
          const redis = getRedis();
          await redis.hincrby(`rider:meta:${updated.riderId.toString()}`, 'activeOrders', -1);
        } catch {
          // Non-fatal
        }
      }

      // M4: Enqueue async dispatch when order becomes READY (never inside HTTP request)
      if (targetStatus === 'READY') {
        await enqueueOrderDispatch(updated._id, 1, 0);
      }

      await publishOrderEvent(updated, 'status_update');

      return res.status(200).json(updated.toPublicJSON());
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/:id/track', authenticate, async (req, res, next) => {
  try {
    const orderId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return next(Errors.badRequest('Invalid order id', null, 'INVALID_ID'));
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return next(Errors.notFound('Order not found', 'ORDER_NOT_FOUND'));
    }

    const isOwner =
      req.user.role === 'admin' ||
      order.customerId.toString() === req.user.id ||
      order.restaurantId.toString() === req.user.id ||
      (order.riderId && order.riderId.toString() === req.user.id);

    if (!isOwner) {
      return next(Errors.forbidden('You do not have access to track this order'));
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Build initial snapshot with live rider location & ETA if assigned
    let riderLocation = null;
    let eta = null;
    if (order.riderId) {
      try {
        const meta = await getRedis().hgetall(`${RIDER_META_PREFIX}${order.riderId.toString()}`);
        if (meta?.lat && meta?.lng) {
          riderLocation = { lat: Number(meta.lat), lng: Number(meta.lng) };
          const target =
            order.status === 'READY' ? order.restaurantLocation : order.deliveryLocation;
          eta = estimateEta({
            fromLat: riderLocation.lat,
            fromLng: riderLocation.lng,
            toLat: target.lat,
            toLng: target.lng,
            speedKmh: meta.speedKmh ? Number(meta.speedKmh) : 25,
          });
        }
      } catch {
        // Non-fatal
      }
    }

    sendEvent('snapshot', {
      type: 'snapshot',
      orderId,
      status: order.status,
      riderId: order.riderId ? order.riderId.toString() : null,
      restaurantLocation: order.restaurantLocation,
      deliveryLocation: order.deliveryLocation,
      location: riderLocation,
      ...(eta || {}),
      timestamp: new Date().toISOString(),
    });

    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
      sendEvent('done', { orderId, status: order.status });
      return res.end();
    }

    const unsubscribe = trackingHub.subscribeOrder(orderId, (payload) => {
      sendEvent(payload.type || 'update', payload);
      if (payload.status === 'DELIVERED' || payload.status === 'CANCELLED') {
        sendEvent('done', { orderId, status: payload.status });
        cleanup();
        res.end();
      }
    });

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };

    req.on('close', cleanup);
    return undefined;
  } catch (err) {
    return next(err);
  }
});

export default router;
