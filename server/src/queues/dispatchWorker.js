import { Worker } from 'bullmq';
import { createRedisClient } from '../config/redis.js';
import { DISPATCH_QUEUE_NAME } from '../queues/dispatchQueue.js';
import { processDispatchJob } from '../services/dispatchService.js';
import { env } from '../config/env.js';

let dispatchWorker = null;

export function startDispatchWorker() {
  if (dispatchWorker) return dispatchWorker;

  dispatchWorker = new Worker(
    DISPATCH_QUEUE_NAME,
    async (job) => {
      return processDispatchJob(job.data);
    },
    {
      connection: createRedisClient(),
      concurrency: 1,
    }
  );

  dispatchWorker.on('failed', (job, err) => {
    if (env.NODE_ENV !== 'test') {
      console.error(`[DispatchWorker] Job ${job?.id} failed:`, err.message);
    }
  });

  return dispatchWorker;
}

export async function stopDispatchWorker() {
  if (dispatchWorker) {
    await dispatchWorker.close();
    dispatchWorker = null;
  }
}
