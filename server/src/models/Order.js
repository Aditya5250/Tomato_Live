import mongoose from 'mongoose';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
];

const orderItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const timelineEntrySchema = new mongoose.Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    actorId: { type: String, default: null },
    note: { type: String, default: null },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    restaurantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    riderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: [(v) => v.length > 0, 'Order must contain at least one item'],
    },
    total: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ORDER_STATUSES,
      default: 'PLACED',
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ['PENDING', 'PAID', 'FAILED'],
      default: 'PENDING',
      index: true,
    },
    paymentEventId: {
      type: String,
      default: null,
    },
    restaurantLocation: {
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    deliveryLocation: {
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    notes: {
      type: String,
      default: '',
    },
    timeline: {
      type: [timelineEntrySchema],
      default: [],
    },
    acceptedAt: { type: Date, default: null },
    readyAt: { type: Date, default: null },
    assignedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: null },
    surgeMultiplier: { type: Number, default: 1.0 },
  },
  {
    timestamps: true,
  }
);

orderSchema.methods.toPublicJSON = function () {
  return {
    id: this._id.toString(),
    status: this.status,
    total: this.total,
    paymentStatus: this.paymentStatus,
    customerId: this.customerId.toString(),
    restaurantId: this.restaurantId.toString(),
    riderId: this.riderId ? this.riderId.toString() : null,
    items: this.items,
    restaurantLocation: this.restaurantLocation,
    deliveryLocation: this.deliveryLocation,
    timeline: this.timeline,
    surgeMultiplier: this.surgeMultiplier,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Order = mongoose.model('Order', orderSchema);
