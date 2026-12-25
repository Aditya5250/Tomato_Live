import mongoose from 'mongoose';

const idempotencyRecordSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    actorId: { type: String, required: true },
    route: { type: String, required: true },
    requestHash: { type: String, required: true },
    statusCode: { type: Number, required: true },
    responseBody: { type: mongoose.Schema.Types.Mixed, required: true },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
      index: { expires: 0 },
    },
  },
  { timestamps: true }
);

idempotencyRecordSchema.index({ key: 1, actorId: 1, route: 1 }, { unique: true });

export const IdempotencyRecord = mongoose.model('IdempotencyRecord', idempotencyRecordSchema);
