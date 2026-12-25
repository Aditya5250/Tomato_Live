import crypto from 'node:crypto';
import { Errors } from '../utils/errors.js';

const DEFAULT_TOLERANCE_SECONDS = 300;

export function parseSignatureHeader(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }
  const parts = headerValue.split(',').map((p) => p.trim());
  let timestamp = null;
  let v1 = null;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') timestamp = val;
    if (key === 'v1') v1 = val;
  }

  if (!timestamp || !v1 || !/^\d+$/.test(timestamp) || !/^[0-9a-fA-F]{64}$/.test(v1)) {
    return null;
  }

  return { timestamp: Number(timestamp), v1: v1.toLowerCase() };
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

export function verifyWebhookSignature({
  headerValue,
  rawBody,
  secret,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
}) {
  const parsed = parseSignatureHeader(headerValue);
  if (!parsed) {
    throw Errors.unauthorized(
      'Missing or malformed X-Signature header',
      'INVALID_WEBHOOK_SIGNATURE'
    );
  }

  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    throw Errors.unauthorized(
      'Webhook timestamp outside allowed tolerance window',
      'WEBHOOK_TIMESTAMP_EXPIRED'
    );
  }

  const expectedHex = signWebhookPayload(secret, parsed.timestamp, rawBody);
  const sigBuf = Buffer.from(parsed.v1, 'hex');
  const expBuf = Buffer.from(expectedHex, 'hex');

  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw Errors.unauthorized('Invalid webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  return parsed;
}
