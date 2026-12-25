import { Queue } from 'bullmq';
import { createRedisClient } from '../config/redis.js';
import { env } from '../config/env.js';

export const DISPATCH_QUEUE_NAME = 'order-dispatch';

let dispatchQueue = null;

export function getDispatchQueue() {
  if (!dispatchQueue) {
    dispatchQueue = new Queue(DISPATCH_QUEUE_NAME, {
      connection: createRedisClient(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }
  return dispatchQueue;
}

export async function enqueueOrderDispatch(orderId, attempt = 1, delayMs = 0) {
  try {
    const queue = getDispatchQueue();
    await queue.add(
      'dispatch-order',
      { orderId: orderId.toString(), attempt },
      {
        delay: delayMs,
        jobId: `dispatch-${orderId.toString()}-attempt-${attempt}`,
      }
    );
  } catch (err) {
    if (env.NODE_ENV !== 'test') {
      console.error('[DispatchQueue] Failed to enqueue job:', err.message);
    }
  }
}

export async function closeDispatchQueue() {
  if (dispatchQueue) {
    await dispatchQueue.close();
    dispatchQueue = null;
  }
}
