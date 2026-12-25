# Tomato Live — Architecture & Trade-Offs

## 1. System Architecture

```mermaid
flowchart LR
  Client[Customer / Restaurant / Rider / Evaluator] --> API[Express API + Zod + Rate Limiter]
  API --> Mongo[(MongoDB Atlas: Orders, Offers, Users, Payments, Idempotency)]
  API --> RedisGeo[(Redis GEO + 60s Heartbeat TTL)]
  API -->|Order READY| Queue[BullMQ Dispatch Queue]
  Queue --> Worker[Async Dispatch Worker]
  Worker -->|GEOSEARCH + Batching + Surge| RedisGeo
  Worker -->|30s Offer + Cascade| Mongo
  API -->|Location / Status| PubSub[(Redis Pub/Sub)]
  PubSub --> SSE[GET /api/orders/:id/track SSE]
  API -->|POST /api/support/ask| Support[Grounded Tool-Calling Engine]
  Support --> Mongo
  Support --> RedisGeo
```

### Module Boundaries (`server/src/`)
- **API & Auth (`routes/`, `middleware/`)**: Express REST API, JWT authentication, RBAC (`customer`, `restaurant`, `rider`, `admin`), Zod request validation, Redis-backed rate limiting, and unified `{ error: { code, message, details } }` error formatting.
- **Order State Machine (`services/orderStateMachine.js`)**: Enforces `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` (+ role-gated `CANCELLED`) and blocks `ACCEPTED` until `paymentStatus === 'PAID'`.
- **Location Store (`services/riderLocationService.js`)**: High-frequency 5s rider GPS ingestion via Redis `GEOADD riders:geo`, 60s `SETEX` heartbeat keys (`rider:heartbeat:<id>`), and metadata hashes (`rider:meta:<id>`).
- **Async Dispatch Engine (`queues/dispatchQueue.js`, `queues/dispatchWorker.js`, `services/dispatchService.js`, `services/dispatchScoring.js`)**: Queue-driven worker triggered on `READY` that queries nearest online riders, applies surge + 2-order route batching scoring, issues 30s-expiring offers, and cascades on timeout.
- **Realtime Tracking (`services/trackingHub.js`)**: Single shared Redis `psubscribe order:track:*` connection fanning out `snapshot`, `rider_assigned`, `location_update`, and `status_update` events with Haversine ETA to SSE clients.
- **Grounded AI Support (`services/supportService.js`, `services/supportTools.js`)**: Executes real DB/Redis tool calls (`getOrderStatus`, `getDispatchTimeline`, `getRiderLocation`, `classifyDelayReason`) and constrains answers strictly to verified tool outputs.

---

## 2. Data Model

### MongoDB Collections
- **`users`** (`models/User.js`): `name`, `email` (unique sparse), `passwordHash`, `role` (`customer | restaurant | rider | admin`), GeoJSON `location` (`2dsphere`), `capacity`, `activeOrderCount`, `isOnline`, `lastSeenAt`.
- **`orders`** (`models/Order.js`): `customerId`, `restaurantId`, `riderId`, `items[]`, `total`, `status`, `paymentStatus`, `paymentEventId`, `restaurantLocation`, `deliveryLocation`, `timeline[]`, `surgeMultiplier`, lifecycle timestamps (`acceptedAt`, `readyAt`, `assignedAt`, `pickedUpAt`, `deliveredAt`, `cancelledAt`).
- **`offers`** (`models/Offer.js`): `orderId`, `riderId`, `status` (`PENDING | ACCEPTED | EXPIRED | CANCELLED | REJECTED`), `attempt`, `expiresAt`, `respondedAt`. Indexed on `{ riderId, status, expiresAt }` and `{ orderId, status }`.
- **`idempotencyrecords`** (`models/IdempotencyRecord.js`): Unique `{ key, actorId, route }`, `requestHash` (SHA-256), `statusCode`, `responseBody`, TTL `expiresAt` (24h).
- **`paymentevents`** (`models/PaymentEvent.js`): Unique `eventId`, `type`, `orderId`, `amount`, `processedAt`.

### Redis Keys
- `riders:geo` (Sorted Set / GEO): Rider `[lng, lat]` coordinates.
- `rider:heartbeat:<riderId>` (String, `EX 60`): Presence TTL; key expiry marks rider offline.
- `rider:meta:<riderId>` (Hash): `lat`, `lng`, `speedKmh`, `capacity`, `activeOrders`, `updatedAt`.
- `rider:orders:<riderId>` (Set): Active order IDs for 5s location fanout.
- `rider:dbsync:<riderId>` (String, `EX 30`): Throttles lazy MongoDB location sync to once per 30s.
- `order:track:<orderId>` (Pub/Sub channel): Live status, location, and ETA events.

---

## 3. Key Trade-Offs & Concurrency Guarantees

1. **Preventing Double Assignment Without Distributed Locks Alone**:
   - **Choice**: 3-stage atomic `findOneAndUpdate` chain (`Offer` → `User` capacity `$lt` → `Order` `riderId: null`) with compensating rollback on contention.
   - **Trade-off**: Slightly more DB round trips per accept (~3 fast indexed queries) in exchange for strict ACID-like guarantees at the document level even if Redis locks expire or restart.
2. **Post-Timeout Offer Acceptance**:
   - **Choice**: `Offer.findOneAndUpdate` requires `status: 'PENDING'` AND `expiresAt: { $gt: now }`.
   - **Trade-off**: Even if a BullMQ delayed expiry job is slightly delayed under load, a late accept is still rejected deterministically with `409 OFFER_EXPIRED` at read/claim time.
3. **Scaling 5-Second Rider Pings**:
   - **Choice**: Write every ping to Redis in a single pipeline (`GEOADD` + `SETEX` + `HSET`) and sync MongoDB lazily at most once every 30s per rider.
   - **Trade-off**: MongoDB `User.location` may lag by up to 30s, which is acceptable because all dispatch `GEOSEARCH` and live SSE tracking read from Redis.
4. **SSE over WebSockets**:
   - **Choice**: Server-Sent Events (`GET /api/orders/:id/track`) over a shared Redis Pub/Sub subscriber.
   - **Trade-off**: Unidirectional (server → client), which fits customer order tracking cleanly without WebSocket handshake/proxy overhead, and supports standard HTTP load balancers and browser `EventSource`.
