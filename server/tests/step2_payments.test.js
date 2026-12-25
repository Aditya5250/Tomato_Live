import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  signWebhookPayload,
  verifyWebhookSignature,
} from '../src/services/webhookSignature.js';

describe('Step 2.2: Payment Webhook Signature & Replay Protection', () => {
  const app = createApp();
  const secret = env.PAYMENT_WEBHOOK_SECRET; // whsec_aiopen_r2_test

  it('verifies valid HMAC-SHA256 X-Signature', () => {
    const now = Math.floor(Date.now() / 1000);
    const rawBody = JSON.stringify({
      id: 'evt_123',
      type: 'payment.succeeded',
      data: { order_id: '507f1f77bcf86cd799439011', amount: 25.5 },
    });
    const sig = signWebhookPayload(secret, now, rawBody);

    const parsed = verifyWebhookSignature({
      headerValue: `t=${now},v1=${sig}`,
      rawBody,
      secret,
      nowSeconds: now,
    });
    assert.equal(parsed.timestamp, now);
    assert.equal(parsed.v1, sig);
  });

  it('rejects forged signature via HTTP with 401 INVALID_WEBHOOK_SIGNATURE', async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      id: 'evt_forged',
      type: 'payment.succeeded',
      data: { order_id: '507f1f77bcf86cd799439011', amount: 25.5 },
    };
    const forgedSig = signWebhookPayload('wrong_secret', now, JSON.stringify(payload));

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', `t=${now},v1=${forgedSig}`)
      .send(payload);

    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_WEBHOOK_SIGNATURE');
  });

  it('rejects missing X-Signature header with 401 INVALID_WEBHOOK_SIGNATURE', async () => {
    const res = await request(app)
      .post('/api/payments/webhook')
      .send({
        id: 'evt_nosig',
        type: 'payment.succeeded',
        data: { order_id: '507f1f77bcf86cd799439011', amount: 10 },
      });

    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_WEBHOOK_SIGNATURE');
  });

  it('rejects replayed webhook with expired timestamp (>300s old) with 401 WEBHOOK_TIMESTAMP_EXPIRED', async () => {
    const staleTs = Math.floor(Date.now() / 1000) - 600;
    const rawBody = JSON.stringify({
      id: 'evt_stale',
      type: 'payment.succeeded',
      data: { order_id: '507f1f77bcf86cd799439011', amount: 25.5 },
    });
    const sig = signWebhookPayload(secret, staleTs, rawBody);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', `t=${staleTs},v1=${sig}`)
      .send(rawBody);

    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'WEBHOOK_TIMESTAMP_EXPIRED');
  });

  it('rejects invalid payload body even with valid signature (400 VALIDATION_ERROR)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const rawBody = JSON.stringify({ id: '', type: 'unknown.event', data: {} });
    const sig = signWebhookPayload(secret, now, rawBody);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', `t=${now},v1=${sig}`)
      .send(rawBody);

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });
});
