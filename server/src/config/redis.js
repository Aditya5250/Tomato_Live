import Redis from 'ioredis';
import { env } from './env.js';

let redisClient = null;
let subscriberClient = null;

export function createRedisClient(options = {}) {
  const isTest = env.NODE_ENV === 'test';
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: isTest,
    retryStrategy: isTest ? () => null : undefined,
    ...options,
  });
}

export function getRedis() {
  if (!redisClient) {
    redisClient = createRedisClient();
    redisClient.on('error', (err) => {
      if (env.NODE_ENV !== 'test') {
        console.error('[Redis] Error:', err.message);
      }
    });
  }
  return redisClient;
}

export function getRedisSubscriber() {
  if (!subscriberClient) {
    subscriberClient = createRedisClient();
    subscriberClient.on('error', (err) => {
      if (env.NODE_ENV !== 'test') {
        console.error('[Redis Sub] Error:', err.message);
      }
    });
  }
  return subscriberClient;
}

export async function closeRedis() {
  if (subscriberClient) {
    await subscriberClient.quit();
    subscriberClient = null;
  }
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}
