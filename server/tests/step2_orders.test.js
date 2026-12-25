import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { validateOrderTransition } from '../src/services/orderStateMachine.js';

describe('Step 2.1: Order State Machine & Route Validation', () => {
  const app = createApp();
  const customerId = '507f1f77bcf86cd799439011';
  const restaurantId = '507f1f77bcf86cd799439012';
  const riderId = '507f1f77bcf86cd799439013';
  const otherRiderId = '507f1f77bcf86cd799439014';

  const makeOrder = (overrides = {}) => ({
    status: 'PLACED',
    paymentStatus: 'PAID',
    customerId: { toString: () => customerId },
    restaurantId: { toString: () => restaurantId },
    riderId: { toString: () => riderId },
    ...overrides,
  });

  it('allows legal state transitions with proper roles', () => {
    assert.doesNotThrow(() =>
      validateOrderTransition({
        order: makeOrder({ status: 'PLACED', paymentStatus: 'PAID' }),
        targetStatus: 'ACCEPTED',
        actor: { id: restaurantId, role: 'restaurant' },
      })
    );
    assert.doesNotThrow(() =>
      validateOrderTransition({
        order: makeOrder({ status: 'ACCEPTED' }),
        targetStatus: 'READY',
        actor: { id: restaurantId, role: 'restaurant' },
      })
    );
    assert.doesNotThrow(() =>
      validateOrderTransition({
        order: makeOrder({ status: 'READY' }),
        targetStatus: 'PICKED_UP',
        actor: { id: riderId, role: 'rider' },
      })
    );
    assert.doesNotThrow(() =>
      validateOrderTransition({
        order: makeOrder({ status: 'PICKED_UP' }),
        targetStatus: 'DELIVERED',
        actor: { id: riderId, role: 'rider' },
      })
    );
  });

  it('rejects illegal state transitions (e.g., PLACED -> DELIVERED, DELIVERED -> CANCELLED)', () => {
    assert.throws(
      () =>
        validateOrderTransition({
          order: makeOrder({ status: 'PLACED' }),
          targetStatus: 'DELIVERED',
          actor: { id: riderId, role: 'admin' },
        }),
      (err) => err.statusCode === 409 && err.code === 'INVALID_STATE_TRANSITION'
    );

    assert.throws(
      () =>
        validateOrderTransition({
          order: makeOrder({ status: 'DELIVERED' }),
          targetStatus: 'CANCELLED',
          actor: { id: customerId, role: 'admin' },
        }),
      (err) => err.statusCode === 409 && err.code === 'INVALID_STATE_TRANSITION'
    );
  });

  it('blocks PLACED -> ACCEPTED when paymentStatus is not PAID', () => {
    assert.throws(
      () =>
        validateOrderTransition({
          order: makeOrder({ status: 'PLACED', paymentStatus: 'PENDING' }),
          targetStatus: 'ACCEPTED',
          actor: { id: restaurantId, role: 'restaurant' },
        }),
      (err) => err.statusCode === 409 && err.code === 'PAYMENT_REQUIRED'
    );
  });

  it('enforces actor ownership on READY and PICKED_UP', () => {
    assert.throws(
      () =>
        validateOrderTransition({
          order: makeOrder({ status: 'READY' }),
          targetStatus: 'PICKED_UP',
          actor: { id: otherRiderId, role: 'rider' },
        }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );

    assert.throws(
      () =>
        validateOrderTransition({
          order: makeOrder({ status: 'ACCEPTED' }),
          targetStatus: 'READY',
          actor: { id: customerId, role: 'customer' },
        }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );
  });

  it('requires Idempotency-Key header on POST /api/orders', async () => {
    const token = signToken({ id: customerId, role: 'customer' });
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurantId,
        items: [{ name: 'Margherita Pizza', quantity: 1, price: 12.5 }],
        deliveryLocation: { lat: 12.9716, lng: 77.5946 },
      });

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  });

  it('validates status enum on POST /api/orders/:id/status', async () => {
    const token = signToken({ id: restaurantId, role: 'restaurant' });
    const res = await request(app)
      .post('/api/orders/507f1f77bcf86cd799439099/status')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'FLYING' });

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });
});
