import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { answerSupportQuestion } from '../src/services/supportService.js';

describe('Step 4.2: Grounded AI Support & Ops Delay Classifier', () => {
  const app = createApp();
  const customerId = '507f1f77bcf86cd799439011';
  const orderId = '507f1f77bcf86cd799439099';

  it('answers "where is my order?" grounded in real tool outputs (PICKED_UP + ETA)', async () => {
    const result = await answerSupportQuestion({
      orderId,
      question: 'Where is my order?',
      deps: {
        getOrderStatusTool: async () => ({
          found: true,
          orderId,
          status: 'PICKED_UP',
          paymentStatus: 'PAID',
          riderId: 'rider_1',
          pickedUpAt: new Date(Date.now() - 5 * 60_000),
        }),
        getDispatchTimelineTool: async () => ({
          totalOffers: 1,
          expiredOffers: 0,
          pendingOffers: 0,
          acceptedOffers: 1,
          attempts: [],
        }),
        getRiderLocationTool: async () => ({
          assigned: true,
          riderId: 'rider_1',
          online: true,
          location: { lat: 12.9716, lng: 77.5946 },
          eta: { distanceKm: 1.8, etaSeconds: 260, etaMinutes: 5 },
        }),
      },
    });

    assert.equal(result.grounded, true);
    assert.equal(result.status, 'PICKED_UP');
    assert.equal(result.delayClassification.reason, 'NONE');
    assert.match(result.answer, /PICKED_UP/);
    assert.match(result.answer, /5 min/);
    assert.equal(result.toolCalls.length, 4);
  });

  it('classifies DISPATCH_CONTENTION when READY order has expired offers', async () => {
    const result = await answerSupportQuestion({
      orderId,
      question: 'Why is it late?',
      deps: {
        getOrderStatusTool: async () => ({
          found: true,
          orderId,
          status: 'READY',
          paymentStatus: 'PAID',
          riderId: null,
          readyAt: new Date(Date.now() - 4 * 60_000),
        }),
        getDispatchTimelineTool: async () => ({
          totalOffers: 3,
          expiredOffers: 2,
          pendingOffers: 1,
          acceptedOffers: 0,
          attempts: [],
        }),
        getRiderLocationTool: async () => ({ assigned: false, online: false }),
      },
    });

    assert.equal(result.status, 'READY');
    assert.equal(result.delayClassification.reason, 'DISPATCH_CONTENTION');
    assert.equal(result.delayClassification.severity, 'high');
    assert.match(result.answer, /READY/);
  });

  it('classifies RIDER_OFFLINE_OR_SILENT when assigned rider stops pinging', async () => {
    const result = await answerSupportQuestion({
      orderId,
      question: 'Why is my rider not moving?',
      deps: {
        getOrderStatusTool: async () => ({
          found: true,
          orderId,
          status: 'PICKED_UP',
          paymentStatus: 'PAID',
          riderId: 'rider_9',
          pickedUpAt: new Date(Date.now() - 10 * 60_000),
        }),
        getDispatchTimelineTool: async () => ({
          totalOffers: 1,
          expiredOffers: 0,
          pendingOffers: 0,
          acceptedOffers: 1,
          attempts: [],
        }),
        getRiderLocationTool: async () => ({
          assigned: true,
          riderId: 'rider_9',
          online: false,
          location: null,
          eta: null,
        }),
      },
    });

    assert.equal(result.delayClassification.reason, 'RIDER_OFFLINE_OR_SILENT');
    assert.equal(result.delayClassification.severity, 'high');
  });

  it('validates /api/support/ask payload and auth', async () => {
    const noAuth = await request(app).post('/api/support/ask').send({ orderId, question: 'Hi' });
    assert.equal(noAuth.status, 401);

    const token = signToken({ id: customerId, role: 'customer' });
    const badBody = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId, question: '' });
    assert.equal(badBody.status, 400);
    assert.equal(badBody.body.error.code, 'VALIDATION_ERROR');
  });
});
