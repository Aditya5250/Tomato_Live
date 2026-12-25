import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { getRedis } from '../config/redis.js';
import { env } from '../config/env.js';

function createStore(prefix) {
  if (env.NODE_ENV === 'test') {
    return undefined; // Use default in-memory store in tests
  }
  const redis = getRedis();
  return new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: (...args) => redis.call(...args),
  });
}

function rateLimitHandler(_req, res) {
  res.status(429).json({
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests, please slow down',
      details: null,
    },
  });
}

export function createRateLimiter({
  windowMs = 60_000,
  max = 600,
  prefix = 'api',
  skip = undefined,
} = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store: createStore(prefix),
    handler: rateLimitHandler,
    skip,
  });
}

export const apiLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 1000,
  prefix: 'api',
  skip: (req) =>
    req.path.startsWith('/api/eval') || req.path.startsWith('/api/payments/webhook'),
});

export const supportLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  prefix: 'support',
});
