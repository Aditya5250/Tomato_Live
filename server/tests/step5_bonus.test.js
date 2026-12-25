import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {
  computeZoneSurgeMultiplier,
  scoreRiderCandidate,
  selectBestRider,
} from '../src/services/dispatchScoring.js';
import { createRateLimiter } from '../src/middleware/rateLimiter.js';

describe('Step 5.1: Bonus Features (Surge, Route Batching, Rate Limiting)', () => {
  it('computes zone surge multiplier from readyOrders / availableRiders ratio', () => {
    assert.equal(computeZoneSurgeMultiplier({ readyOrdersCount: 5, availableRidersCount: 10 }), 1.0);
    assert.equal(computeZoneSurgeMultiplier({ readyOrdersCount: 15, availableRidersCount: 10 }), 1.25);
    assert.equal(computeZoneSurgeMultiplier({ readyOrdersCount: 25, availableRidersCount: 10 }), 1.5);
    assert.equal(computeZoneSurgeMultiplier({ readyOrdersCount: 40, availableRidersCount: 10 }), 2.0);
  });

  it('rewards 2-order route batching when rider has an aligned active order', () => {
    const orderRestaurant = { lat: 12.9716, lng: 77.5946 };
    const orderDelivery = { lat: 12.9352, lng: 77.6245 };

    const alignedActiveOrder = {
      restaurantLocation: { lat: 12.972, lng: 77.595 },
      deliveryLocation: { lat: 12.938, lng: 77.626 },
    };

    const unalignedActiveOrder = {
      restaurantLocation: { lat: 12.972, lng: 77.595 },
      deliveryLocation: { lat: 13.05, lng: 77.5 }, // far opposite direction
    };

    const batchedRider = { riderId: 'r_batch', distanceKm: 1.2, activeOrders: 1, capacity: 2 };
    const idleRider = { riderId: 'r_idle', distanceKm: 0.9, activeOrders: 0, capacity: 2 };
    const wrongDirRider = { riderId: 'r_wrong', distanceKm: 0.5, activeOrders: 1, capacity: 2 };

    const scoredAligned = scoreRiderCandidate({
      candidate: batchedRider,
      orderRestaurant,
      orderDelivery,
      activeOrderForRider: alignedActiveOrder,
      surgeMultiplier: 1.5,
    });
    assert.equal(scoredAligned.batched, true);

    const best = selectBestRider({
      candidates: [wrongDirRider, idleRider, batchedRider],
      triedRiderIds: new Set(),
      orderRestaurant,
      orderDelivery,
      activeOrdersByRider: new Map([
        ['r_batch', alignedActiveOrder],
        ['r_wrong', unalignedActiveOrder],
      ]),
      surgeMultiplier: 1.5,
    });

    assert.equal(best.riderId, 'r_batch');
    assert.equal(best.batched, true);
  });

  it('enforces rate limiting with consistent 429 RATE_LIMITED error format', async () => {
    const miniApp = express();
    miniApp.use(createRateLimiter({ windowMs: 60_000, max: 2, prefix: 'test' }));
    miniApp.get('/ping', (_req, res) => res.json({ ok: true }));

    const r1 = await request(miniApp).get('/ping');
    const r2 = await request(miniApp).get('/ping');
    const r3 = await request(miniApp).get('/ping');

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.equal(r3.body.error.code, 'RATE_LIMITED');
  });
});
