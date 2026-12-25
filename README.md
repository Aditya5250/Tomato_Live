# Tomato Live

Real-time food order dispatch, rider location ingestion, and live customer tracking backend built on **MERN + Redis** (MongoDB, Express, React, Node.js, Redis GEO, BullMQ).

## Live Deployment

- **Backend API (Render):** https://tomato-live-api-hpgc.onrender.com
- **OpenAPI / Swagger Docs:** https://tomato-live-api-hpgc.onrender.com/docs
- **Health Check:** https://tomato-live-api-hpgc.onrender.com/health
- **Frontend UI (Vercel):** https://tomatolive-nu.vercel.app

*(Note: The Render free tier spins down after inactivity, so the first request after idle may take ~30–50 seconds to wake up.)*

---

## How It Works

```mermaid
flowchart LR
  Client[Customer / Restaurant / Rider] --> API[Express API + Rate Limiter]
  API --> Mongo[(MongoDB Atlas)]
  API --> RedisGeo[(Redis GEO + 60s Heartbeat TTL)]
  API -->|Order READY| Queue[BullMQ Dispatch Queue]
  Queue --> Worker[Async Dispatch Worker]
  Worker -->|GEOSEARCH + Batching + Surge| RedisGeo
  Worker -->|30s Offer + Cascade| Mongo
  API -->|Location / Status| PubSub[(Redis Pub/Sub)]
  PubSub --> SSE[GET /api/orders/:id/track SSE]
```

### Design Highlights

- **Zero Double Assignment:** Accepting an offer runs a three-step atomic claim using `findOneAndUpdate`:
  1. Claim the `PENDING`, non-expired `Offer` (`expiresAt > now`).
  2. Increment the rider's `activeOrderCount` only when `activeOrderCount < capacity`.
  3. Assign `riderId` on the `Order` only when `status === 'READY'` and `riderId === null`. If another rider won the race, the rider's capacity increment rolls back immediately.
- **30-Second Cascading Offers:** When an order hits `READY`, the HTTP handler only enqueues a BullMQ job and returns right away. The worker picks the nearest online rider, creates a 30-second offer, and schedules a delayed cascade check. If the rider accepts after 30s, the server rejects with `409 OFFER_EXPIRED` and the worker moves on to the next rider.
- **Scaling 5-Second Location Pings:** `POST /api/riders/:id/location` pipelines `GEOADD`, a 60-second `SETEX` heartbeat, and `HSET` metadata into Redis in one round trip. Riders silent for >60 seconds expire automatically and are pruned from `GEOSEARCH`. MongoDB is synced lazily at most once every 30 seconds per rider.
- **Realtime SSE Tracking & ETA:** `GET /api/orders/:id/track` (also accepts `?token=` for browser `EventSource`) sends an initial `snapshot` and streams `status_update`, `rider_assigned`, and `location_update` events with recalculated Haversine ETA over a shared Redis Pub/Sub hub.
- **Signed & Idempotent Payments:** `POST /api/payments/webhook` verifies `X-Signature: t=<unix>,v1=<hex HMAC-SHA256>` against the raw request body (`whsec_aiopen_r2_test`), rejects timestamps older than 300s, deduplicates by event `id`, and transitions `PLACED → ACCEPTED` only on `payment.succeeded`.
- **Grounded AI Support:** `POST /api/support/ask` fetches real order, dispatch-attempt, and rider-location state via tool calls (`getOrderStatus`, `getDispatchTimeline`, `getRiderLocation`, `classifyDelayReason`) so it never invents a status, and classifies delay causes for ops (`DISPATCH_CONTENTION`, `RESTAURANT_PREP_DELAY`, `PAYMENT_PENDING`, `RIDER_OFFLINE_OR_SILENT`, `TRANSIT_DELAY`).
- **Bonus Features:** 2-order route batching for riders with aligned pickups/drop-offs, surge-aware zone multipliers (`1.0x–2.0x`), and Redis-backed rate limiting (`429 RATE_LIMITED`).

---

## API & SSE Reference

| Endpoint | Auth / Role | Purpose |
|---|---|---|
| `POST /api/auth/register` | Public | Register `customer`, `restaurant`, `rider`, or `admin` |
| `POST /api/auth/login` | Public | Authenticate and receive JWT |
| `GET /api/auth/restaurants` | Public | List registered restaurants |
| `POST /api/orders` | `customer` | Create order (requires `Idempotency-Key` header) |
| `GET /api/orders` | Authenticated | List orders scoped to the current user |
| `GET /api/orders/:id` | Owner / Admin | Get order details (`id`, `status`, `total`, `timeline`) |
| `POST /api/orders/:id/status` | Role-gated | Transition `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` or `CANCELLED` |
| `GET /api/orders/:id/track` | Owner / Admin | SSE stream (`snapshot`, `rider_assigned`, `location_update`, `status_update`, `done`) |
| `POST /api/riders/:id/location` | `rider` | Ingest GPS ping (`{ lat, lng, speedKmh? }`) |
| `GET /api/riders/:id/offers` | `rider` | List active offers (`{ offers: [{ offer_id, order_id }] }`) |
| `POST /api/riders/:id/offers/:offerId/accept` | `rider` | Atomically accept a pending offer |
| `POST /api/payments/webhook` | `X-Signature` | Process signed payment webhook idempotently |
| `POST /api/support/ask` | Owner / Admin | Grounded AI order status & delay explanation |
| `POST /api/eval/actors` | `ENABLE_EVAL_HOOKS` | Bulk-create riders, restaurants, and customers for testing |

---

## Local Development & Testing

### 1. Start MongoDB & Redis
```bash
docker compose up -d
```

### 2. Run the Backend
```bash
cd server
cp .env.example .env
npm install
npm start
```

### 3. Run the Frontend
```bash
cd client
cp .env.example .env
npm install
npm run dev
```

### 4. Run Tests & 100-Rider Simulator
```bash
cd server
NODE_ENV=test npm test   # 38 unit & concurrency race tests
npm run simulate         # 100 moving riders + 200 concurrent orders
```

---

## Test Logins & Quick Verification

For automated evaluation, use the eval actor hook (enabled via `ENABLE_EVAL_HOOKS=true`):
```bash
curl -X POST https://tomato-live-api-hpgc.onrender.com/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders": 3, "restaurants": 1, "customers": 1, "near": {"lat": 12.9716, "lng": 77.5946}, "rider_capacity": 2}'
```

For manual testing in the React UI (`https://tomatolive-nu.vercel.app`), register new accounts directly on the Login/Register screen using any email/password (min 6 chars) for `customer`, `restaurant`, or `rider` roles.

---

## Feature Status

| Area | Status | Notes |
|---|---|---|
| **M1** Auth, RBAC, Zod validation, unified errors | Complete | `customer`, `restaurant`, `rider`, `admin` JWTs |
| **M2** Order state machine & `Idempotency-Key` | Complete | Atomic transitions + SHA-256 payload check |
| **M3** Redis GEO rider locations & 60s offline TTL | Complete | Lazy MongoDB sync every 30s |
| **M4** Async BullMQ dispatch & race-safe acceptance | Complete | 30s cascading offers, zero double assignment |
| **M5** Live SSE tracking & dynamic ETA | Complete | Shared Redis Pub/Sub hub + Haversine ETA |
| **M6** Signed & idempotent payment webhook | Complete | `whsec_aiopen_r2_test`, 300s replay window |
| **M7** Grounded AI support & ops delay classifier | Complete | Tool-grounded (`getOrderStatus`, `getDispatchTimeline`, `getRiderLocation`) |
| **G1** Dispatch race integration tests | Complete | `38/38` passing (`NODE_ENV=test npm test`) |
| **G2** 100-rider / 200-order simulator | Complete | `server/scripts/simulate.js` (`0` double assignments) |
| **Bonus** Route batching, surge, rate limiting | Complete | 2-order aligned batching + Redis rate limiter |
| **Docs & Deployment** | Complete | [ARCHITECTURE.md](./ARCHITECTURE.md), `/docs`, Render + Vercel |

---

## AI Usage Log

- **AI Assistant Used:** Antigravity (Google DeepMind) during development for scaffolding Express/Mongoose/Redis modules, writing unit/race test cases, building the React/Vite tracking UI, and drafting documentation.
- **Runtime AI Feature (`M7`):** `POST /api/support/ask` optionally calls Gemini (`gemini-2.5-flash` via `GEMINI_API_KEY`) strictly grounded on verified tool outputs (`getOrderStatus`, `getDispatchTimeline`, `getRiderLocation`, `classifyDelayReason`), with a deterministic tool-synthesizing fallback when no API key is configured.

