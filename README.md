# Tomato Live — Order Dispatch & Live Tracking Backend (MERN + Redis)

High-throughput order dispatch, 5-second rider location ingestion, race-safe concurrent offer assignment, real-time SSE tracking with dynamic ETA, signed payment webhooks, and grounded AI support.

---

## Architecture

```mermaid
flowchart LR
  Client[Customer / Restaurant / Rider] --> API[Express API + Rate Limiter]
  API --> Mongo[(MongoDB: Orders, Offers, Users, Payments, Idempotency)]
  API --> RedisGeo[(Redis GEO + 60s Heartbeat TTL)]
  API -->|Order READY| Queue[BullMQ Dispatch Queue]
  Queue --> Worker[Async Dispatch Worker]
  Worker -->|GEOSEARCH + Batching + Surge| RedisGeo
  Worker -->|30s Offer + Cascade| Mongo
  API -->|Location / Status| PubSub[(Redis Pub/Sub)]
  PubSub --> SSE[GET /api/orders/:id/track SSE]
```

### Tech Stack (MERN + Redis)
- **MongoDB + Mongoose**: Orders, Users/Actors, Offers, Idempotency Records, Payment Events
- **Express.js + Node.js**: REST API, Zod validation, JWT RBAC, SSE Gateway, Swagger UI (`/docs`)
- **Redis (`ioredis` + `bullmq`)**: `GEOADD`/`GEOSEARCH` rider index, 60s heartbeat TTL, async dispatch queue, Pub/Sub for SSE, rate limiting
- **React + Vite (`client/`)**: Optional live order tracking & AI support UI

---

## Quick Start

### 1. Start MongoDB & Redis
```bash
docker compose up -d
```

### 2. Configure & Start Backend
```bash
cd server
cp .env.example .env
npm install
npm start
```

Server runs at `http://localhost:3000`.  
Interactive OpenAPI docs: **`http://localhost:3000/docs`** (raw spec at `/docs/openapi.json`).

### Environment Variables (`server/.env`)
| Variable | Default / Required | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/tomato_live` | MongoDB connection string |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection string |
| `JWT_SECRET` | `dev_jwt_secret_change_in_production` | JWT signing secret |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | HMAC-SHA256 secret for `/api/payments/webhook` |
| `ENABLE_EVAL_HOOKS` | `true` | Enables `POST /api/eval/actors` |
| `GEMINI_API_KEY` | *(optional)* | Enables Gemini 2.5 Flash tool-grounded answers (falls back to deterministic tool synthesis if unset) |

---

## API Contract & Endpoints

### Auth & Roles (`customer`, `restaurant`, `rider`, `admin`)
- `POST /api/auth/register` — Create user, returns `{ token, user }`
- `POST /api/auth/login` — Authenticate, returns `{ token, user }`
- `GET /api/auth/me` — Current user profile

### Eval Test Hooks
- `POST /api/eval/actors` — Bulk-creates riders, restaurants, and customers near `{ lat, lng }` with JWT tokens and seeds Redis GEO + 60s heartbeats.

### Orders & State Machine (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`)
- `POST /api/orders` *(requires `Idempotency-Key` header)* — Idempotent order creation with SHA-256 payload hash verification.
- `GET /api/orders/:id` — Returns order JSON including `id`, `status`, `total`, `paymentStatus`, `riderId`, and `timeline`.
- `POST /api/orders/:id/status` — Enforces legal transitions, role/ownership rules, and `paymentStatus === 'PAID'` before `ACCEPTED`. Transitioning to `READY` enqueues an async dispatch job.

### Payments
- `POST /api/payments/webhook` — Verifies `X-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`, rejects stale timestamps (>300s), deduplicates by event `id`, and transitions `PLACED → ACCEPTED`.

### Rider Locations & Concurrent Dispatch
- `POST /api/riders/:id/location` — High-frequency GPS ping stored in Redis GEO + 60s heartbeat TTL (`rider:heartbeat:<id>`). Riders silent >60s are automatically excluded/marked offline. Also fans out live location + Haversine ETA to active order SSE streams.
- `GET /api/riders/:id/offers` — Returns `{"offers": [{"offer_id", "order_id"}]}` for active non-expired offers.
- `POST /api/riders/:id/offers/:offerId/accept` — Race-safe 3-stage atomic claim:
  1. Claims `PENDING` non-expired `Offer` (`expiresAt > now`).
  2. Atomically increments rider `activeOrderCount` only if `activeOrderCount < capacity`.
  3. Atomically assigns `Order` only if `status === 'READY'` and `riderId === null` (rolling back rider capacity if another rider won).

### Realtime Tracking (SSE)
- `GET /api/orders/:id/track` *(supports `Authorization: Bearer` or `?token=<jwt>`)* — Server-Sent Events stream:
  - `event: snapshot` — Initial order status, rider coordinates, and ETA.
  - `event: status_update` / `rider_assigned` / `location_update` — Real-time updates pushed via shared Redis Pub/Sub hub.
  - `event: done` — Emitted when order reaches `DELIVERED` or `CANCELLED`.

### Grounded AI Support
- `POST /api/support/ask` — Executes real DB/Redis tool calls (`getOrderStatus`, `getDispatchTimeline`, `getRiderLocation`, `classifyDelayReason`) to answer *"where is my order?"* and *"why is it late?"* without ever inventing a status, plus ops delay classification (`DISPATCH_CONTENTION`, `RESTAURANT_PREP_DELAY`, `PAYMENT_PENDING`, `RIDER_OFFLINE_OR_SILENT`, `TRANSIT_DELAY`).

### Bonus Features
- **2-Order Route Batching**: Riders with `activeOrders === 1` and `capacity >= 2` receive a scoring bonus for aligned pickups (≤1.5 km) and drop-offs (≤3.0 km).
- **Surge-Aware Assignment**: Dynamically computes `1.0x–2.0x` surge multiplier from `readyOrders / availableRiders`.
- **Rate Limiting**: Redis-backed rate limiting returning standard `429 RATE_LIMITED` responses.

---

## Testing & Simulation

```bash
# Run unit + race-condition tests
cd server
NODE_ENV=test npm test

# Run 100-rider / 200-order live simulator (requires running server + Mongo + Redis)
npm run simulate
```

---

## Walkthrough Notes
1. **Preventing Double Assignment**: `acceptOffer` uses atomic conditional `findOneAndUpdate` on `Offer` (`status: 'PENDING', expiresAt > now`), `User` (`$expr: { $lt: ['$activeOrderCount', '$capacity'] }`), and `Order` (`status: 'READY', riderId: null`) with automatic rollback if any downstream step fails.
2. **Accepting After 30s Timeout**: `Offer.findOneAndUpdate` checks `expiresAt: { $gt: now }`; expired offers are marked `EXPIRED` and rejected with `409 OFFER_EXPIRED`, while the BullMQ delayed job cascades the order to the next nearest rider.
3. **Scaling 5s Location Writes**: Pings write to Redis in-memory (`GEOADD` + `SETEX` + `HSET` in a single pipeline) rather than MongoDB, with MongoDB synced lazily at most once every 30s per rider.
