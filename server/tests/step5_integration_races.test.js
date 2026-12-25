import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { acceptOffer } from '../src/services/dispatchService.js';
import { Offer } from '../src/models/Offer.js';
import { User } from '../src/models/User.js';
import { Order } from '../src/models/Order.js';

describe('Step 5.2 (G1): Dispatch Race Integration Tests', () => {
  it('guarantees zero double assignment when two riders accept the same order concurrently', async () => {
    const orderId = '507f1f77bcf86cd799439099';
    const rider1 = '507f1f77bcf86cd799439011';
    const rider2 = '507f1f77bcf86cd799439012';
    const offer1 = '507f1f77bcf86cd799439021';
    const offer2 = '507f1f77bcf86cd799439022';

    const state = {
      order: {
        _id: orderId,
        status: 'READY',
        riderId: null,
        restaurantLocation: { lat: 12.9716, lng: 77.5946 },
      },
      riders: new Map([
        [rider1, { _id: rider1, activeOrderCount: 0, capacity: 2, location: { coordinates: [77.59, 12.97] } }],
        [rider2, { _id: rider2, activeOrderCount: 0, capacity: 2, location: { coordinates: [77.59, 12.97] } }],
      ]),
      offers: new Map([
        [offer1, { _id: offer1, orderId, riderId: rider1, status: 'PENDING', expiresAt: new Date(Date.now() + 30_000) }],
        [offer2, { _id: offer2, orderId, riderId: rider2, status: 'PENDING', expiresAt: new Date(Date.now() + 30_000) }],
      ]),
    };

    const orig = {
      OfferFoaU: Offer.findOneAndUpdate,
      OfferUpdateMany: Offer.updateMany,
      UserFoaU: User.findOneAndUpdate,
      UserUpdateOne: User.updateOne,
      OrderFoaU: Order.findOneAndUpdate,
    };

    Offer.findOneAndUpdate = async (filter, update) => {
      const o = state.offers.get(filter._id);
      if (!o || o.riderId !== filter.riderId || o.status !== 'PENDING') return null;
      o.status = update.$set.status;
      return o;
    };
    Offer.updateMany = async () => ({ modifiedCount: 1 });
    User.findOneAndUpdate = async (filter, update) => {
      const r = state.riders.get(filter._id);
      if (!r || r.activeOrderCount >= r.capacity) return null;
      r.activeOrderCount += update.$inc.activeOrderCount;
      return r;
    };
    User.updateOne = async (filter, update) => {
      const r = state.riders.get(filter._id);
      if (r && update.$inc?.activeOrderCount) {
        r.activeOrderCount += update.$inc.activeOrderCount;
      }
      return { modifiedCount: 1 };
    };
    Order.findOneAndUpdate = async (filter, update) => {
      if (state.order.status !== filter.status || state.order.riderId !== null) return null;
      state.order.riderId = update.$set.riderId;
      return { ...state.order, _id: { toString: () => orderId } };
    };

    try {
      const results = await Promise.allSettled([
        acceptOffer({ riderId: rider1, offerId: offer1 }),
        acceptOffer({ riderId: rider2, offerId: offer2 }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      assert.equal(fulfilled.length, 1, 'Exactly one rider must win the order');
      assert.equal(rejected.length, 1, 'Second rider must be rejected');
      assert.equal(rejected[0].reason.code, 'ORDER_ALREADY_ASSIGNED');

      const winnerId = fulfilled[0].value.rider_id;
      const loserId = winnerId === rider1 ? rider2 : rider1;
      assert.equal(state.riders.get(winnerId).activeOrderCount, 1);
      assert.equal(state.riders.get(loserId).activeOrderCount, 0, 'Loser capacity must roll back to 0');
    } finally {
      Offer.findOneAndUpdate = orig.OfferFoaU;
      Offer.updateMany = orig.OfferUpdateMany;
      User.findOneAndUpdate = orig.UserFoaU;
      User.updateOne = orig.UserUpdateOne;
      Order.findOneAndUpdate = orig.OrderFoaU;
    }
  });

  it('enforces rider capacity strictly under parallel offer acceptances (capacity = 2, 3 parallel accepts)', async () => {
    const riderId = '507f1f77bcf86cd799439011';
    const orders = ['507f1f77bcf86cd7994390a1', '507f1f77bcf86cd7994390a2', '507f1f77bcf86cd7994390a3'];
    const offers = ['507f1f77bcf86cd7994390b1', '507f1f77bcf86cd7994390b2', '507f1f77bcf86cd7994390b3'];

    const rider = { _id: riderId, activeOrderCount: 0, capacity: 2, location: { coordinates: [77.59, 12.97] } };
    const orderMap = new Map(
      orders.map((id) => [id, { _id: id, status: 'READY', riderId: null, restaurantLocation: { lat: 12.97, lng: 77.59 } }])
    );
    const offerMap = new Map(
      offers.map((id, i) => [id, { _id: id, orderId: orders[i], riderId, status: 'PENDING', expiresAt: new Date(Date.now() + 30_000) }])
    );

    const orig = {
      OfferFoaU: Offer.findOneAndUpdate,
      OfferUpdateOne: Offer.updateOne,
      OfferUpdateMany: Offer.updateMany,
      UserFoaU: User.findOneAndUpdate,
      OrderFoaU: Order.findOneAndUpdate,
    };

    Offer.findOneAndUpdate = async (filter, update) => {
      const o = offerMap.get(filter._id);
      if (!o || o.status !== 'PENDING') return null;
      o.status = update.$set.status;
      return o;
    };
    Offer.updateOne = async () => ({ modifiedCount: 1 });
    Offer.updateMany = async () => ({ modifiedCount: 1 });
    User.findOneAndUpdate = async (_filter, update) => {
      if (rider.activeOrderCount >= rider.capacity) return null;
      rider.activeOrderCount += update.$inc.activeOrderCount;
      return rider;
    };
    Order.findOneAndUpdate = async (filter, update) => {
      const ord = orderMap.get(filter._id);
      if (!ord || ord.riderId !== null) return null;
      ord.riderId = update.$set.riderId;
      return { ...ord, _id: { toString: () => ord._id } };
    };

    try {
      const results = await Promise.allSettled(
        offers.map((offerId) => acceptOffer({ riderId, offerId }))
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      assert.equal(fulfilled.length, 2, 'Rider with capacity 2 must accept at most 2 orders');
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.code, 'RIDER_AT_CAPACITY');
      assert.equal(rider.activeOrderCount, 2);
    } finally {
      Offer.findOneAndUpdate = orig.OfferFoaU;
      Offer.updateOne = orig.OfferUpdateOne;
      Offer.updateMany = orig.OfferUpdateMany;
      User.findOneAndUpdate = orig.UserFoaU;
      Order.findOneAndUpdate = orig.OrderFoaU;
    }
  });
});
