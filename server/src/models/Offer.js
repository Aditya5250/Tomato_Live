import mongoose from 'mongoose';

const offerSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    riderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'REJECTED'],
      default: 'PENDING',
      index: true,
    },
    attempt: {
      type: Number,
      default: 1,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    respondedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

offerSchema.index({ riderId: 1, status: 1, expiresAt: 1 });
offerSchema.index({ orderId: 1, status: 1 });

export const Offer = mongoose.model('Offer', offerSchema);
