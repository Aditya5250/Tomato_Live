import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { getRedis } from './config/redis.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiLimiter, supportLimiter } from './middleware/rateLimiter.js';
import authRoutes from './routes/auth.routes.js';
import evalRoutes from './routes/eval.routes.js';
import orderRoutes from './routes/orders.routes.js';
import paymentRoutes from './routes/payments.routes.js';
import riderRoutes from './routes/riders.routes.js';
import supportRoutes from './routes/support.routes.js';
import { openApiSpec } from './docs/openapi.js';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Preserve rawBody for HMAC-SHA256 webhook signature verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/health', async (_req, res) => {
    const mongoReady = mongoose.connection.readyState === 1;
    let redisReady = false;
    try {
      const pong = await getRedis().ping();
      redisReady = pong === 'PONG';
    } catch {
      redisReady = false;
    }

    const healthy = mongoReady && redisReady;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      services: {
        mongodb: mongoReady ? 'up' : 'down',
        redis: redisReady ? 'up' : 'down',
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/docs/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use('/api', apiLimiter);
  app.use('/api/auth', authRoutes);
  app.use('/api/eval', evalRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/support', supportLimiter, supportRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
