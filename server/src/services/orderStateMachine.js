import { Errors } from '../utils/errors.js';

export const ALLOWED_TRANSITIONS = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

const TRANSITION_ROLES = {
  'PLACED->ACCEPTED': ['restaurant', 'admin'],
  'PLACED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'ACCEPTED->READY': ['restaurant', 'admin'],
  'ACCEPTED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'READY->PICKED_UP': ['rider', 'admin'],
  'READY->CANCELLED': ['restaurant', 'admin'],
  'PICKED_UP->DELIVERED': ['rider', 'admin'],
};

export function validateOrderTransition({ order, targetStatus, actor }) {
  const currentStatus = order.status;

  if (currentStatus === targetStatus) {
    throw Errors.conflict(
      `Order is already in ${currentStatus} status`,
      { currentStatus, targetStatus },
      'INVALID_STATE_TRANSITION'
    );
  }

  const allowedNext = ALLOWED_TRANSITIONS[currentStatus] || [];
  if (!allowedNext.includes(targetStatus)) {
    throw Errors.conflict(
      `Illegal order transition from ${currentStatus} to ${targetStatus}`,
      { currentStatus, targetStatus, allowedNext },
      'INVALID_STATE_TRANSITION'
    );
  }

  const key = `${currentStatus}->${targetStatus}`;
  const allowedRoles = TRANSITION_ROLES[key] || [];
  if (!allowedRoles.includes(actor.role)) {
    throw Errors.forbidden(
      `Role '${actor.role}' cannot transition order from ${currentStatus} to ${targetStatus}`
    );
  }

  // M6: Only accept order after payment succeeds (unless admin override)
  if (targetStatus === 'ACCEPTED' && order.paymentStatus !== 'PAID' && actor.role !== 'admin') {
    throw Errors.conflict(
      'Order cannot be accepted before payment succeeds',
      { paymentStatus: order.paymentStatus },
      'PAYMENT_REQUIRED'
    );
  }

  // Only the assigned rider (or admin) can mark PICKED_UP or DELIVERED
  if (
    (targetStatus === 'PICKED_UP' || targetStatus === 'DELIVERED') &&
    actor.role === 'rider'
  ) {
    if (!order.riderId || order.riderId.toString() !== actor.id) {
      throw Errors.forbidden('Only the assigned rider can update this order');
    }
  }

  // Only the owning restaurant can mark READY
  if (targetStatus === 'READY' && actor.role === 'restaurant') {
    if (order.restaurantId.toString() !== actor.id) {
      throw Errors.forbidden('Only the owning restaurant can mark this order READY');
    }
  }

  // Only the owning customer can cancel their order
  if (targetStatus === 'CANCELLED' && actor.role === 'customer') {
    if (order.customerId.toString() !== actor.id) {
      throw Errors.forbidden('Customers can only cancel their own orders');
    }
  }
}
