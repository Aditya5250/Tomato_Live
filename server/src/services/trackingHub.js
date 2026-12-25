import { EventEmitter } from 'node:events';
import { getRedisSubscriber } from '../config/redis.js';
import { env } from '../config/env.js';

class TrackingHub extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.initialized = false;
  }

  ensureSubscribed() {
    if (this.initialized) return;
    this.initialized = true;
    if (env.NODE_ENV === 'test') return;

    try {
      const sub = getRedisSubscriber();
      sub.psubscribe('order:track:*').catch((err) => {
        if (env.NODE_ENV !== 'test') {
          console.error('[TrackingHub] psubscribe error:', err.message);
        }
      });

      sub.on('pmessage', (_pattern, channel, message) => {
        try {
          const payload = JSON.parse(message);
          this.emit(channel, payload);
        } catch {
          // Ignore malformed messages
        }
      });
    } catch {
      // Non-fatal in isolated tests
    }
  }

  subscribeOrder(orderId, listener) {
    this.ensureSubscribed();
    const channel = `order:track:${orderId}`;
    this.on(channel, listener);
    return () => {
      this.off(channel, listener);
    };
  }

  emitLocal(orderId, payload) {
    this.emit(`order:track:${orderId}`, payload);
  }
}

export const trackingHub = new TrackingHub();
