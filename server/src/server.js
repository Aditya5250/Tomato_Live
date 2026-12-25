import { env } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { getRedis, closeRedis } from './config/redis.js';
import { createApp } from './app.js';
import { startDispatchWorker, stopDispatchWorker } from './queues/dispatchWorker.js';
import { closeDispatchQueue } from './queues/dispatchQueue.js';
import { sweepOfflineRiders } from './services/riderLocationService.js';

async function start() {
  await connectDB();
  console.log('[MongoDB] Connected');

  const redis = getRedis();
  await redis.ping();
  console.log('[Redis] Connected');

  startDispatchWorker();
  console.log('[DispatchWorker] Started');

  const sweepTimer = setInterval(() => {
    sweepOfflineRiders().catch(() => {});
  }, 15_000);

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    console.log(`[Tomato Live] Server listening on http://localhost:${env.PORT}`);
  });

  const shutdown = async (signal) => {
    console.log(`\n[${signal}] Shutting down gracefully...`);
    clearInterval(sweepTimer);
    server.close(async () => {
      await stopDispatchWorker();
      await closeDispatchQueue();
      await closeRedis();
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('[Startup Error]', err);
  process.exit(1);
});
