import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models/User.js';
import { authenticate, signToken } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const registerSchema = {
  body: z.object({
    name: z.string().min(1).max(120),
    email: z.string().email(),
    password: z.string().min(6).max(128),
    role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
    capacity: z.number().int().min(1).max(10).optional(),
    location: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .optional(),
  }),
};

const loginSchema = {
  body: z.object({
    email: z.string().email(),
    password: z.string().min(1),
  }),
};

router.post('/register', validate(registerSchema), async (req, res, next) => {
  try {
    const { name, email, password, role, capacity, location } = req.body;
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      return next(Errors.conflict('Email already registered', { email }, 'EMAIL_EXISTS'));
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash,
      role,
      capacity: role === 'rider' ? capacity ?? 2 : undefined,
      location: location
        ? { type: 'Point', coordinates: [location.lng, location.lat] }
        : { type: 'Point', coordinates: [0, 0] },
    });

    const token = signToken(user);
    return res.status(201).json({
      token,
      user: user.toPublicJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
    if (!user || !user.passwordHash) {
      return next(Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS'));
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return next(Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS'));
    }

    const token = signToken(user);
    return res.status(200).json({
      token,
      user: user.toPublicJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return next(Errors.notFound('User not found'));
    }
    return res.status(200).json({ user: user.toPublicJSON() });
  } catch (err) {
    return next(err);
  }
});

router.get('/restaurants', async (_req, res, next) => {
  try {
    const restaurants = await User.find({ role: 'restaurant' })
      .sort({ createdAt: -1 })
      .limit(50);
    return res.status(200).json({
      restaurants: restaurants.map((r) => r.toPublicJSON()),
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
