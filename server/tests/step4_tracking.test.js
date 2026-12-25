import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { trackingHub } from '../src/services/trackingHub.js';

describe('Step 4.1: Realtime Tracking Hub & SSE Endpoint', () => {
  const app = createApp();
  const customerId = '507f1f77bcf86cd799439011';

  it('delivers live tracking events to subscribed listeners and cleans up on unsubscribe', () => {
    const received = [];
    const orderId = '507f1f77bcf86cd799439099';
    const unsubscribe = trackingHub.subscribeOrder(orderId, (evt) => {
      received.push(evt);
    });

    trackingHub.emitLocal(orderId, {
      type: 'location_update',
      orderId,
      location: { lat: 12.97, lng: 77.59 },
      etaMinutes: 8,
    });

    assert.equal(received.length, 1);
    assert.equal(received[0].etaMinutes, 8);

    unsubscribe();

    trackingHub.emitLocal(orderId, { type: 'location_update', orderId });
    assert.equal(received.length, 1);
  });

  it('requires authentication on GET /api/orders/:id/track', async () => {
    const res = await request(app).get('/api/orders/507f1f77bcf86cd799439099/track');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHORIZED');
  });

  it('rejects invalid order ID on GET /api/orders/:id/track with 400 INVALID_ID', async () => {
    const token = signToken({ id: customerId, role: 'customer' });
    const res = await request(app).get('/api/orders/bad-id/track?token=' + token);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'INVALID_ID');
  });
});
