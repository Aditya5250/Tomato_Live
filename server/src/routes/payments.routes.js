import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Order } from '../models/Order.js';
import { PaymentEvent } from '../models/PaymentEvent.js';
import { validate } from '../middleware/validate.js';
import { verifyWebhookSignature } from '../services/webhookSignature.js';
import { getRedis } from '../config/redis.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const webhookSchema = {
  body: z.object({
    id: z.string().min(1),
    type: z.enum(['payment.succeeded', 'payment.failed']),
    data: z.object({
      order_id: z.string().min(1),
      amount: z.number().min(0).optional().default(0),
    }),
  }),
};

router.post(
  '/webhook',
  (req, _res, next) => {
    try {
      const headerValue = req.headers['x-signature'];
      const rawBody = req.rawBody ?? JSON.stringify(req.body);
      verifyWebhookSignature({
        headerValue,
        rawBody,
        secret: env.PAYMENT_WEBHOOK_SECRET,
      });
      next();
    } catch (err) {
      next(err);
    }
  },
  validate(webhookSchema),
  async (req, res, next) => {
    try {
      const { id: eventId, type, data } = req.body;
      const { order_id: orderId, amount } = data;

      if (!mongoose.Types.ObjectId.isValid(orderId)) {
        return next(Errors.badRequest('Invalid data.order_id', null, 'INVALID_ID'));
      }

      // Idempotently claim this event ID
      try {
        await PaymentEvent.create({
          eventId,
          type,
          orderId,
          amount,
        });
      } catch (err) {
        if (err?.code === 11000) {
          return res.status(200).json({
            received: true,
            duplicate: true,
            eventId,
          });
        }
        throw err;
      }

      const order = await Order.findById(orderId);
      if (!order) {
        return next(Errors.notFound('Order not found', 'ORDER_NOT_FOUND'));
      }

      if (type === 'payment.succeeded') {
        const now = new Date();
        const updated = await Order.findOneAndUpdate(
          { _id: order._id, status: 'PLACED' },
          {
            $set: {
              status: 'ACCEPTED',
              paymentStatus: 'PAID',
              paymentEventId: eventId,
              acceptedAt: now,
            },
            $push: {
              timeline: {
                status: 'ACCEPTED',
                at: now,
                actorId: 'payment-webhook',
                note: `Payment succeeded (${eventId})`,
              },
            },
          },
          { new: true }
        );

        const finalOrder = updated || order;
        if (updated) {
          try {
            const redis = getRedis();
            await redis.publish(
              `order:track:${orderId}`,
              JSON.stringify({
                type: 'status_update',
                orderId,
                status: 'ACCEPTED',
                riderId: null,
                timestamp: now.toISOString(),
              })
            );
          } catch {
            // Non-fatal
          }
        }

        return res.status(200).json({
          received: true,
          duplicate: false,
          eventId,
          order: {
            id: finalOrder._id.toString(),
            status: finalOrder.status,
            paymentStatus: finalOrder.paymentStatus,
          },
        });
      }

      // payment.failed
      await Order.findByIdAndUpdate(order._id, {
        $set: { paymentStatus: 'FAILED', paymentEventId: eventId },
      });

      return res.status(200).json({
        received: true,
        duplicate: false,
        eventId,
        order: {
          id: order._id.toString(),
          status: order.status,
          paymentStatus: 'FAILED',
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
