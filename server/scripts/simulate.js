import crypto from 'node:crypto';

const BASE_URL = process.env.SIM_BASE_URL || 'http://localhost:3000';
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const RIDER_COUNT = Number(process.env.SIM_RIDERS || 100);
const ORDER_COUNT = Number(process.env.SIM_ORDERS || 200);
const CENTER = { lat: 12.9716, lng: 77.5946 };

async function api(path, { method = 'GET', token, headers = {}, body } = {}) {
  const rawBody = body ? JSON.stringify(body) : undefined;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(rawBody ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: rawBody,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function signWebhook(bodyObj) {
  const t = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify(bodyObj);
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
  return { t, raw, header: `t=${t},v1=${v1}` };
}

async function main() {
  console.log(`[Simulator] Target: ${BASE_URL}`);
  console.log(`[Simulator] Spawning ${RIDER_COUNT} riders, 20 restaurants, 50 customers...`);

  const actorsRes = await api('/api/eval/actors', {
    method: 'POST',
    body: {
      riders: RIDER_COUNT,
      restaurants: 20,
      customers: 50,
      near: CENTER,
      rider_capacity: 2,
    },
  });

  if (!actorsRes.ok) {
    console.error('[Simulator] Failed to spawn actors:', actorsRes.status, actorsRes.data);
    process.exit(1);
  }

  const { riders, restaurants, customers } = actorsRes.data;
  console.log(`[Simulator] Created ${riders.length} riders, ${restaurants.length} restaurants, ${customers.length} customers.`);

  // Start 5s moving rider location pings
  const riderCoords = riders.map(() => ({
    lat: CENTER.lat + (Math.random() - 0.5) * 0.02,
    lng: CENTER.lng + (Math.random() - 0.5) * 0.02,
  }));

  const pingAllRiders = async () => {
    await Promise.allSettled(
      riders.map((r, idx) => {
        riderCoords[idx].lat += (Math.random() - 0.5) * 0.0008;
        riderCoords[idx].lng += (Math.random() - 0.5) * 0.0008;
        return api(`/api/riders/${r.id}/location`, {
          method: 'POST',
          token: r.token,
          body: { ...riderCoords[idx], speedKmh: 28 },
        });
      })
    );
  };

  await pingAllRiders();
  const pingInterval = setInterval(() => {
    pingAllRiders().catch(() => {});
  }, 5000);

  // Create 200 orders -> pay via signed webhook -> mark READY
  console.log(`[Simulator] Creating, paying, and readying ${ORDER_COUNT} orders...`);
  const createdOrders = [];

  for (let i = 0; i < ORDER_COUNT; i++) {
    const customer = customers[i % customers.length];
    const restaurant = restaurants[i % restaurants.length];

    const orderRes = await api('/api/orders', {
      method: 'POST',
      token: customer.token,
      headers: { 'Idempotency-Key': `sim-order-${Date.now()}-${i}` },
      body: {
        restaurantId: restaurant.id,
        items: [{ name: 'Tomato Special Bowl', quantity: 1, price: 14.99 }],
        deliveryLocation: {
          lat: CENTER.lat + (Math.random() - 0.5) * 0.025,
          lng: CENTER.lng + (Math.random() - 0.5) * 0.025,
        },
      },
    });

    if (!orderRes.ok) continue;
    const order = orderRes.data;
    createdOrders.push({ order, restaurant, customer });

    const evtBody = {
      id: `evt_sim_${Date.now()}_${i}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    };
    const sig = signWebhook(evtBody);

    await fetch(`${BASE_URL}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sig.header,
      },
      body: sig.raw,
    });

    await api(`/api/orders/${order.id}/status`, {
      method: 'POST',
      token: restaurant.token,
      body: { status: 'READY' },
    });
  }

  console.log(`[Simulator] ${createdOrders.length} orders READY. Polling rider offers & accepting...`);

  const assignedOrders = new Map();
  let doubleAssignments = 0;
  const deadline = Date.now() + 30_000;

  while (assignedOrders.size < createdOrders.length && Date.now() < deadline) {
    await Promise.allSettled(
      riders.map(async (r) => {
        const offersRes = await api(`/api/riders/${r.id}/offers`, { token: r.token });
        const offers = offersRes.data?.offers || [];
        for (const offer of offers) {
          const acc = await api(`/api/riders/${r.id}/offers/${offer.offer_id}/accept`, {
            method: 'POST',
            token: r.token,
          });
          if (acc.ok) {
            if (assignedOrders.has(offer.order_id)) {
              doubleAssignments++;
            } else {
              assignedOrders.set(offer.order_id, r);
              // Complete delivery lifecycle
              await api(`/api/orders/${offer.order_id}/status`, {
                method: 'POST',
                token: r.token,
                body: { status: 'PICKED_UP' },
              });
              await api(`/api/orders/${offer.order_id}/status`, {
                method: 'POST',
                token: r.token,
                body: { status: 'DELIVERED' },
              });
            }
          }
        }
      })
    );
    await new Promise((r) => setTimeout(r, 500));
  }

  clearInterval(pingInterval);

  console.log('--- Simulation Summary ---');
  console.log(`Orders Created:     ${createdOrders.length}`);
  console.log(`Orders Dispatched:  ${assignedOrders.size}`);
  console.log(`Double Assignments: ${doubleAssignments}`);
  if (doubleAssignments > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[Simulator Error]', err);
  process.exit(1);
});
