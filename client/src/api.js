export const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const WEBHOOK_TEST_SECRET = 'whsec_aiopen_r2_test';

export async function apiRequest(path, { method = 'GET', token, headers = {}, body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Request failed (${res.status})`;
    const code = data?.error?.code || 'ERROR';
    throw new Error(`${code}: ${msg}`);
  }
  return data;
}

export async function signAndSendPaymentWebhook({ orderId, amount }) {
  const payload = {
    id: `evt_ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'payment.succeeded',
    data: { order_id: orderId, amount },
  };
  const rawBody = JSON.stringify(payload);
  const t = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(WEBHOOK_TEST_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(`${t}.${rawBody}`));
  const v1 = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const res = await fetch(`${API_BASE}/api/payments/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': `t=${t},v1=${v1}`,
    },
    body: rawBody,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Webhook failed (${res.status})`);
  }
  return data;
}
