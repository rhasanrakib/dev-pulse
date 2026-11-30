# Redis for Ephemeral Runtime State and MongoDB for Configuration

DevRelay runs as a modular monolith with an in-process worker, yet must scale cleanly to multiple replicas without expanding MongoDB beyond its five configuration collections. We decided to keep MongoDB strictly as the persistent source of truth for configuration while backing all ephemeral runtime state—BullMQ queues, configuration cache, admin sessions, and rate-limit counters—in Redis under isolated key prefixes.

## Considered Options

- **In-memory sessions and rate limits** — simpler for a single node, but breaks horizontal scaling and drops admin sessions on restart.
- **MongoDB-backed sessions and queue fallback** — reduces reliance on Redis during outages, but violates the strict collection boundary and risks persisting **Notification** payloads in MongoDB.

## Consequences

- Redis becomes a hard runtime dependency: when Redis is unavailable, `POST /api/v1/notifications` fails closed with `503` (never falling back to MongoDB) and admin login/cache invalidation surface explicit operational errors.
- Cache flush operations in `/admin/settings` must delete only the `devrelay:config:v1:*` namespace and never issue `FLUSHDB`, to avoid wiping active BullMQ **Deliveries**, admin sessions, or rate-limit state.
