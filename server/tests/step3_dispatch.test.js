import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { acceptOffer } from '../src/services/dispatchService.js';
import { Offer } from '../src/models/Offer.js';
import { User } from '../src/models/User.js';
import { Order } from '../src/models/Order.js';

describe('Step 3.2: Dispatch Offers & Race-Safe Acceptance', () => {
  const app = createApp();
  const riderA = '507f1f77bcf86cd799439013';
  const riderB = '507f1f77bcf86cd799439014';
  const offerId = '507f1f77bcf86cd799439055';
  const orderId = '507f1f77bcf86cd799439066';

  it('blocks rider A from viewing or accepting rider B offers (403 FORBIDDEN)', async () => {
    const tokenA = signToken({ id: riderA, role: 'rider' });

    const listRes = await request(app)
      .get(`/api/riders/${riderB}/offers`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(listRes.status, 403);
    assert.equal(listRes.body.error.code, 'FORBIDDEN');

    const acceptRes = await request(app)
      .post(`/api/riders/${riderB}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(acceptRes.status, 403);
    assert.equal(acceptRes.body.error.code, 'FORBIDDEN');
  });

  it('rejects post-timeout offer acceptance with 409 OFFER_EXPIRED', async () => {
    const origFindOneAndUpdate = Offer.findOneAndUpdate;
    const origFindById = Offer.findById;
    const origUpdateOne = Offer.updateOne;

    Offer.findOneAndUpdate = async () => null;
    Offer.findById = async () => ({
      _id: offerId,
      riderId: { toString: () => riderA },
      status: 'PENDING',
      expiresAt: new Date(Date.now() - 5000),
    });
    Offer.updateOne = async () => ({ modifiedCount: 1 });

    try {
      await assert.rejects(
        () => acceptOffer({ riderId: riderA, offerId }),
        (err) => err.statusCode === 409 && err.code === 'OFFER_EXPIRED'
      );
    } finally {
      Offer.findOneAndUpdate = origFindOneAndUpdate;
      Offer.findById = origFindById;
      Offer.updateOne = origUpdateOne;
    }
  });

  it('rejects acceptance when rider is at capacity and marks offer REJECTED', async () => {
    const origOfferFoaU = Offer.findOneAndUpdate;
    const origOfferUpdate = Offer.updateOne;
    const origUserFoaU = User.findOneAndUpdate;

    Offer.findOneAndUpdate = async () => ({ _id: offerId, orderId, riderId: riderA });
    Offer.updateOne = async () => ({ modifiedCount: 1 });
    User.findOneAndUpdate = async () => null; // capacity full

    try {
      await assert.rejects(
        () => acceptOffer({ riderId: riderA, offerId }),
        (err) => err.statusCode === 409 && err.code === 'RIDER_AT_CAPACITY'
      );
    } finally {
      Offer.findOneAndUpdate = origOfferFoaU;
      Offer.updateOne = origOfferUpdate;
      User.findOneAndUpdate = origUserFoaU;
    }
  });

  it('rolls back rider activeOrderCount if order was already assigned concurrently', async () => {
    const origOfferFoaU = Offer.findOneAndUpdate;
    const origUserFoaU = User.findOneAndUpdate;
    const origUserUpdate = User.updateOne;
    const origOrderFoaU = Order.findOneAndUpdate;

    let rolledBack = false;
    Offer.findOneAndUpdate = async () => ({ _id: offerId, orderId, riderId: riderA });
    User.findOneAndUpdate = async () => ({ _id: riderA, activeOrderCount: 1, capacity: 2 });
    Order.findOneAndUpdate = async () => null; // already assigned to another rider!
    User.updateOne = async (_filter, update) => {
      if (update?.$inc?.activeOrderCount === -1) rolledBack = true;
      return { modifiedCount: 1 };
    };

    try {
      await assert.rejects(
        () => acceptOffer({ riderId: riderA, offerId }),
        (err) => err.statusCode === 409 && err.code === 'ORDER_ALREADY_ASSIGNED'
      );
      assert.equal(rolledBack, true);
    } finally {
      Offer.findOneAndUpdate = origOfferFoaU;
      User.findOneAndUpdate = origUserFoaU;
      User.updateOne = origUserUpdate;
      Order.findOneAndUpdate = origOrderFoaU;
    }
  });
});
