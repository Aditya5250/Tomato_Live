import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken, requireRole, authenticate } from '../src/middleware/auth.js';

describe('Step 1.2: Auth, RBAC, Validation & OpenAPI Docs', () => {
  const app = createApp();

  it('serves OpenAPI JSON at /docs/openapi.json and Swagger UI at /docs/', async () => {
    const jsonRes = await request(app).get('/docs/openapi.json');
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.body.openapi, '3.0.3');
    assert.ok(jsonRes.body.paths['/api/eval/actors']);

    const uiRes = await request(app).get('/docs/');
    assert.equal(uiRes.status, 200);
    assert.match(uiRes.text, /Swagger UI/i);
  });

  it('rejects /api/auth/me without Bearer token with 401 UNAUTHORIZED', async () => {
    const res = await request(app).get('/api/auth/me');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHORIZED');
  });

  it('rejects invalid JWT with 401 INVALID_TOKEN', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.valid.jwt');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_TOKEN');
  });

  it('enforces role-based access control (RBAC) via signToken + authenticate + requireRole', () => {
    const customerToken = signToken({ id: '507f1f77bcf86cd799439011', role: 'customer' });
    const req = { headers: { authorization: `Bearer ${customerToken}` } };
    let nextErr = null;

    authenticate(req, {}, (err) => {
      nextErr = err || null;
    });
    assert.equal(nextErr, null);
    assert.deepEqual(req.user, { id: '507f1f77bcf86cd799439011', role: 'customer' });

    const guard = requireRole('restaurant', 'admin');
    guard(req, {}, (err) => {
      nextErr = err || null;
    });
    assert.ok(nextErr);
    assert.equal(nextErr.statusCode, 403);
    assert.equal(nextErr.code, 'FORBIDDEN');
  });

  it('validates /api/auth/register payload with Zod and returns 400 VALIDATION_ERROR', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: '',
      email: 'not-an-email',
      password: '123',
      role: 'superhero',
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(res.body.error.details));
    assert.ok(res.body.error.details.length >= 3);
  });

  it('validates /api/eval/actors payload with Zod', async () => {
    const res = await request(app).post('/api/eval/actors').send({
      riders: -1,
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });
});
