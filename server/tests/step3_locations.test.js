import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { haversineDistanceKm, estimateEta } from '../src/utils/geo.js';

describe('Step 3.1: Rider Location Validation & ETA Calculation', () => {
  const app = createApp();
  const riderA = '507f1f77bcf86cd799439013';
  const riderB = '507f1f77bcf86cd799439014';

  it('computes Haversine distance and sensible ETA', () => {
    const dist = haversineDistanceKm(12.9716, 77.5946, 12.9352, 77.6245);
    assert.ok(dist > 4 && dist < 6, `Expected ~5.1 km, got ${dist}`);

    const eta = estimateEta({
      fromLat: 12.9716,
      fromLng: 77.5946,
      toLat: 12.9352,
      toLng: 77.6245,
      speedKmh: 25,
    });
    assert.ok(eta.etaMinutes >= 10 && eta.etaMinutes <= 15);
    assert.ok(eta.etaSeconds >= 600);
  });

  it('blocks rider A from updating rider B location (403 FORBIDDEN)', async () => {
    const tokenA = signToken({ id: riderA, role: 'rider' });
    const res = await request(app)
      .post(`/api/riders/${riderB}/location`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ lat: 12.9716, lng: 77.5946 });

    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  it('validates lat/lng bounds on POST /api/riders/:id/location', async () => {
    const tokenA = signToken({ id: riderA, role: 'rider' });
    const res = await request(app)
      .post(`/api/riders/${riderA}/location`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ lat: 120, lng: 200 });

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });
});
