import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('Step 1.1: App Scaffold & Error Format', () => {
  const app = createApp();

  it('returns consistent JSON error format on unknown route', async () => {
    const res = await request(app).get('/api/does-not-exist');
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, {
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'Route GET /api/does-not-exist not found',
        details: null,
      },
    });
  });

  it('returns consistent JSON error format on malformed JSON', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{"bad": json}');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'INVALID_JSON');
    assert.equal(res.body.error.message, 'Malformed JSON request body');
  });
});
