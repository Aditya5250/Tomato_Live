import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Order } from '../models/Order.js';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { answerSupportQuestion } from '../services/supportService.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const askSchema = {
  body: z.object({
    orderId: z.string().min(1),
    question: z.string().min(2).max(500),
  }),
};

router.post('/ask', authenticate, validate(askSchema), async (req, res, next) => {
  try {
    const { orderId, question } = req.body;
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return next(Errors.badRequest('Invalid orderId', null, 'INVALID_ID'));
    }

    const order = await Order.findById(orderId).select('customerId restaurantId riderId');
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

    const result = await answerSupportQuestion({ orderId, question });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
});

export default router;
