import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { updateRiderLocation } from '../services/riderLocationService.js';
import { acceptOffer } from '../services/dispatchService.js';
import { Offer } from '../models/Offer.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const locationSchema = {
  body: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    speedKmh: z.number().min(0).max(150).optional(),
  }),
};

router.post(
  '/:id/location',
  authenticate,
  requireRole('rider', 'admin'),
  validate(locationSchema),
  async (req, res, next) => {
    try {
      const riderId = req.params.id;
      if (!mongoose.Types.ObjectId.isValid(riderId)) {
        return next(Errors.badRequest('Invalid rider id', null, 'INVALID_ID'));
      }

      if (req.user.role === 'rider' && req.user.id !== riderId) {
        return next(Errors.forbidden('Riders can only update their own location'));
      }

      const result = await updateRiderLocation({
        riderId,
        lat: req.body.lat,
        lng: req.body.lng,
        speedKmh: req.body.speedKmh,
      });

      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/:id/offers',
  authenticate,
  requireRole('rider', 'admin'),
  async (req, res, next) => {
    try {
      const riderId = req.params.id;
      if (!mongoose.Types.ObjectId.isValid(riderId)) {
        return next(Errors.badRequest('Invalid rider id', null, 'INVALID_ID'));
      }
      if (req.user.role === 'rider' && req.user.id !== riderId) {
        return next(Errors.forbidden('Riders can only view their own offers'));
      }

      const now = new Date();
      const offers = await Offer.find({
        riderId,
        status: 'PENDING',
        expiresAt: { $gt: now },
      })
        .sort({ createdAt: -1 })
        .select('_id orderId expiresAt');

      return res.status(200).json({
        offers: offers.map((o) => ({
          offer_id: o._id.toString(),
          order_id: o.orderId.toString(),
        })),
      });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  requireRole('rider', 'admin'),
  async (req, res, next) => {
    try {
      const { id: riderId, offerId } = req.params;
      if (req.user.role === 'rider' && req.user.id !== riderId) {
        return next(Errors.forbidden('Riders can only accept their own offers'));
      }

      const result = await acceptOffer({ riderId, offerId });
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
