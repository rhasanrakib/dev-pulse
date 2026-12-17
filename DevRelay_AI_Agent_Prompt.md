# Build DevRelay — Centralized Developer Notification Hub

## Project Overview

Build a self-hosted developer notification relay named **DevRelay** (repository: `dev-pulse`).

DevRelay is a centralized notification service where multiple registered **Projects** send **Notifications** to one API. The service distributes **Deliveries** to configured **Integrations** (such as Discord and Slack **Providers**) based on project-specific **Notification Types** and **Route** configuration.

The system must be lightweight, modular, secure, multi-instance safe, and production-minded.

### Domain Glossary & Architecture Decisions

Follow the canonical domain vocabulary in [GLOSSARY.md](./GLOSSARY.md) across schemas, APIs, UI labels, and code (**Project**, **Notification Type**, **Provider**, **Integration**, **Route**, **Notification**, **Delivery**).

Respect the recorded architectural decisions in `docs/adr/`:
- [ADR 0001 — No Notification Storage and Immediate Job Pruning](./docs/adr/0001-no-notification-storage-and-immediate-job-pruning.md)
- [ADR 0002 — Redis for Ephemeral Runtime State and MongoDB for Configuration](./docs/adr/0002-redis-for-runtime-state-and-mongodb-for-config.md)
- [ADR 0003 — Structured API Keys with HMAC-SHA256 and Immediate Rotation](./docs/adr/0003-structured-api-keys-with-hmac-sha256.md)

## 1. Mandatory Technology Stack

Use only the following core stack (all packages must be **latest** and **LTS**):

- NestJS
- TypeScript
- MongoDB
- Mongoose
- BullMQ
- Redis (`ioredis`)
- EJS
- Bootstrap 5 (served locally from `src/public` — no public CDN dependency)
- Express (NestJS HTTP adapter)
- class-validator
- class-transformer
- pnpm

Do not use:
- Next.js, React, Vue, Angular, or another separate frontend framework
- SQL databases
- Notification-history databases
- Microservices architecture

The admin dashboard must be rendered server-side using EJS templates within the NestJS application. Use a modular monolith architecture that is **multi-instance safe via Redis** from day one (zero process-local mutable state assumptions). Initially, the BullMQ worker runs within the same NestJS application.

## 2. Core Requirements

DevRelay must support:

1. Registering and managing multiple **Projects**.
2. Generating unique structured API keys (`dr_live_<keyId>.<secret>`) for Projects (auto-generated on creation, shown only once).
3. Hashing Project API key secrets with peppered HMAC-SHA256 before storing them.
4. Rotating (immediate cutover), revoking (clearing active key), and regenerating API keys.
5. Registering project-specific **Notification Types**.
6. Integrating Discord **Provider** using webhooks.
7. Integrating Slack **Provider** using incoming webhooks.
8. Managing multiple **Integrations** per Provider.
9. Fanning out a **Notification** into independent **Deliveries** across multiple Integrations simultaneously.
10. Managing **Route** configuration separately for each Project.
11. Enabling/disabling Notification Types.
12. Enabling/disabling each Route (Project + Notification Type + Integration) independently.
13. Enabling/disabling Integrations globally.
14. Hard-deleting Projects, Notification Types, and Integrations with cascading cleanup of dependent records and synchronous cache invalidation.
15. Processing Deliveries asynchronously using BullMQ.
16. Retrying transient failed Delivery jobs (with `429 Retry-After` handling and fast-fail on permanent `4xx`).
17. Removing completed and exhausted failed jobs immediately from Redis.
18. Providing a server-rendered admin dashboard with local Bootstrap 5 assets and strict CSP.
19. Providing a synchronous test-integration feature with immediate sanitized pass/fail feedback.
20. Providing live BullMQ queue status.
21. Supporting encrypted Integration credential storage at rest (AES-256-GCM) and webhook SSRF host allowlisting.
22. Providing Project API authentication and optional IP/CIDR allowlists with configurable reverse-proxy trust.
23. Providing `GET /health` readiness checks, Docker deployment, documentation, and real-backend unit/E2E tests.

## 3. Strict No-Notification-Storage Policy

See [ADR 0001](./docs/adr/0001-no-notification-storage-and-immediate-job-pruning.md) and [ADR 0002](./docs/adr/0002-redis-for-runtime-state-and-mongodb-for-config.md).

MongoDB is the persistent source of truth exclusively for configuration and administrative data. Redis holds all ephemeral runtime state across **four isolated key prefixes/namespaces**:

1. **BullMQ queue/job storage** (dedicated BullMQ prefix, e.g., `devrelay:bull`).
2. **Runtime configuration cache** (`devrelay:config:v1:*`).
3. **Admin Express sessions** (`devrelay:session:`).
4. **Rate-limit counters** (`devrelay:ratelimit:`).

MongoDB collections allowed:
- `projects`
- `notification_types`
- `integrations`
- `notification_routes`
- `admin_users`

Do not create:
- `notification_events`
- `notification_deliveries`
- `notification_logs`
- `notification_history`
- `failed_notifications`
- `settings` or `sessions` collections

Never store Notification payloads, Notification content, Delivery history, or individual Delivery results in MongoDB.

Notification payloads may exist temporarily in Redis only as active/waiting/delayed BullMQ job payloads. Configuration values are cached in Redis with bounded TTLs and explicit synchronous invalidation.

Configure BullMQ with `removeOnComplete: true` and `removeOnFail: true`. Do not introduce permanent notification storage as a fallback when Redis is unavailable.

Do not treat Redis as the only persistent source of configuration. If the configuration cache namespace (`devrelay:config:v1:*`) is flushed or expires, configuration must repopulate from MongoDB. Never issue `FLUSHDB`/`FLUSHALL` for cache clearing (doing so would wipe active BullMQ jobs, admin sessions, and rate limits). Never store Notification history or Delivery history in Redis beyond temporary in-flight BullMQ job state.

Do not log full Notification payloads, API key secrets, webhook credentials, or sensitive metadata by default.

## 4. Architecture

Implement:
- NestJS REST API (`/api/v1/*` and `GET /health`)
- NestJS admin controllers (`/admin/*`)
- EJS server-rendered views with locally hosted Bootstrap 5 (`src/public`)
- MongoDB persistent configuration database (Mongoose schemas)
- Redis-backed configuration cache, BullMQ queue, Express sessions, and rate limiting (distinct key prefixes)
- BullMQ notification queue and in-process worker
- Provider abstraction & registry
- Discord Provider
- Slack Provider
- Notification routing service
- Synchronous test-integration path (bypassing BullMQ)
- Admin session authentication (single bootstrapped admin account)
- Project API key authentication guard

Separate modules logically.

The API authenticates, validates, resolves routing, and enqueues one Delivery job per enabled Integration. The worker processes Delivery jobs, verifies Integration state/credentials right before sending, and invokes the appropriate Provider. The worker must never persist Delivery outcomes in MongoDB.

## 5. Database Schemas

### Projects (`projects`)

Create a Project schema with:
- `name`
- `slug` (unique, lowercase kebab-case)
- `description`
- `apiKeyId` (nullable string, unique sparse index — non-secret lookup identifier)
- `apiKeyHash` (nullable string — peppered HMAC-SHA256 digest of the key secret)
- `enabled` (boolean)
- `allowedIps` (array of validated exact IPv4/IPv6 addresses or CIDR ranges; empty = unrestricted)
- `timestamps`

Requirements (see [ADR 0003](./docs/adr/0003-structured-api-keys-with-hmac-sha256.md)):
- Unique `slug`.
- Structured API key format: `dr_live_<keyId>.<secret>`.
- Store only `apiKeyId` and HMAC-SHA256 `apiKeyHash`; never store raw keys.
- Auto-generate an initial API key on Project creation and display it once via a one-time flash banner.
- **Rotate**: immediately replaces `apiKeyId` and `apiKeyHash` and invalidates the old key synchronously (no dual-key grace window).
- **Revoke**: clears `apiKeyId` and `apiKeyHash` to `null` while leaving the Project record intact (can remain `enabled: true` with no active key until regenerated).
- Project enable/disable.
- Optional IP/CIDR allowlist validated on save.
- Hard delete from admin UI (with confirmation modal) cascading deletion of all dependent `notification_types` and `notification_routes` plus synchronous cache invalidation.

### Notification Types (`notification_types`)

Create a NotificationType schema with:
- `projectId`
- `key` (lowercase pattern `^[a-z0-9][a-z0-9._-]{0,63}$`)
- `name`
- `description`
- `enabled` (boolean, default `true`)
- `timestamps`

Requirements:
- Unique `(projectId, key)`.
- Project-specific Notification Types.
- Enable/disable Notification Type.
- Explicit registration via `POST /api/v1/notification-types` or admin UI, **or** auto-registration on the first Notification sent with an unknown key (name derived from the key, `autoRegistered: true`, capped by `MAX_NOTIFICATION_TYPES_PER_PROJECT`). Either way the type is created with `enabled: true` and **zero** Routes (never auto-enables delivery routing). See ADR 0004.
- Admin UI groups a Project's types by **Notification Type Group** (key prefix before the first `.`, `other` when there is none).
- Hard delete from admin UI (with confirmation modal) cascading deletion of dependent `notification_routes` plus synchronous cache invalidation.

### Integrations (`integrations`)

Create an Integration schema with:
- `name`
- `provider` (`discord` | `slack`)
- `credentialsEncrypted` (versioned AES-256-GCM envelope: `v1:<iv>:<authTag>:<ciphertext>`)
- `config` (provider-specific non-secret options, e.g., Discord `username`, `avatarUrl`)
- `enabled` (boolean)
- `timestamps`

Providers initially:
- `discord`
- `slack`

Requirements:
- Integration credentials must be encrypted at rest using AES-256-GCM with a fresh random 96-bit IV per write and a validated 32-byte `ENCRYPTION_KEY` environment variable.
- Enforce HTTPS and strict Provider webhook host allowlists (`discord.com`, `discordapp.com` for Discord; `hooks.slack.com` for Slack) by default, with an opt-in `ALLOW_CUSTOM_WEBHOOK_HOSTS=true` override permitted only when `NODE_ENV !== 'production'`.
- Never expose decrypted credentials in list or edit views.
- On edit, leaving the webhook URL input blank keeps the existing encrypted credential; display only a masked status indicator (`Configured — leave blank to keep`).
- Allow Integration creation, editing, synchronous testing, enabling, disabling, and hard deletion (with confirmation modal, cascading deletion of dependent `notification_routes` and synchronous cache invalidation).
- Multiple Integrations of the same Provider must be supported.

### Notification Routes (`notification_routes`)

Create a NotificationRoute schema with:
- `projectId`
- `notificationTypeId`
- `integrationId`
- `enabled` (boolean)
- `timestamps`

Requirements:
- Unique `(projectId, notificationTypeId, integrationId)`.
- Independent Route toggle per Project, Notification Type, and Integration.

### Admin Users (`admin_users`)

Create an AdminUser schema with:
- `username` (unique)
- `passwordHash` (bcrypt or Argon2)
- `timestamps`

Requirements:
- Single bootstrapped admin account seeded on startup from environment variables only when `admin_users` is empty.
- No public admin registration and no multi-admin CRUD.
- Password change supported via `/admin/settings`.

## 6. Notification Routing Rules & Consistency Boundary

A Notification is eligible to fan out to an Integration at request acceptance only when:
- The **Project** is enabled.
- The **Notification Type** exists and is enabled.
- The **Route** is enabled.
- The **Integration** is enabled.

Resolve all eligible Integrations before enqueueing using cached lookups or batch queries (avoid N+1 queries). Each eligible Integration receives its own BullMQ Delivery job so a failure in one Integration never blocks another.

### In-Flight Delivery Consistency Boundary

- **At accept time**: the fan-out plan (which Integrations receive Delivery jobs) is resolved and frozen. Subsequent changes to Project, Notification Type, or Route toggles do not alter already-enqueued Deliveries.
- **At delivery time (worker)**: immediately before invoking the Provider (including retries), the worker fetches the latest target **Integration** (from Redis cache / MongoDB), checks that it still exists and is `enabled`, and decrypts its latest credentials. If the Integration has been disabled or deleted since enqueue time, the worker drops the Delivery cleanly without retrying.

## 6A. Redis Configuration Cache

Use Redis to cache frequently accessed configuration required by the Notification API and workers. MongoDB remains the authoritative source of truth.

### Configuration to Cache

Cache configuration such as:
- Project lookup by `apiKeyId` and by `projectId` (including `apiKeyHash`, `enabled`, and `allowedIps`).
- Project Notification Types and their `enabled` status.
- Enabled Routes for a `(projectId, notificationTypeId)` pair.
- Integration metadata and `credentialsEncrypted` (keep credentials encrypted at rest in Redis; decrypt only in the worker immediately before Provider use).

Never cache raw Project API keys. Never put Notification payloads into the configuration cache.

### Cache Key Design

Use a consistent application prefix and versioned key names:
- `devrelay:config:v1:project:<projectId>`
- `devrelay:config:v1:project-by-key-id:<apiKeyId>`
- `devrelay:config:v1:types:<projectId>`
- `devrelay:config:v1:routes:<projectId>:<notificationTypeId>`
- `devrelay:config:v1:integration:<integrationId>`

Never use a raw API key as a Redis key; use only the non-secret `apiKeyId`. Keep configuration cache keys strictly isolated from BullMQ (`devrelay:bull`), sessions (`devrelay:session:`), and rate limits (`devrelay:ratelimit:`). Do not manually delete or modify BullMQ-managed keys.

### Cache Read Strategy & Stampede Protection

Implement cache-aside with in-process singleflight deduplication:
1. Read the required configuration from Redis.
2. On a cache hit, validate and use the cached configuration.
3. On a cache miss, deduplicate concurrent in-flight misses for the same key (singleflight), read from MongoDB, and populate Redis with the configured TTL.
4. Continue processing.

Default configurable TTLs:
- **60 seconds** for security-sensitive entries (Projects, API key lookups, Integrations).
- **300 seconds** for Notification Types and Routes.

### Updating and Invalidating Cached Configuration

MongoDB must be updated first. Only after the MongoDB write succeeds should the application synchronously invalidate all affected Redis cache keys using targeted `DEL` with up to **3 brief retries**.

Every configuration mutation must invalidate all affected cache keys, including:
- Project creation, update, enable/disable, and deletion (including cascade-deleted types/routes and old `apiKeyId`).
- API key rotation, revocation, and regeneration (invalidating previous `apiKeyId` and Project cache).
- Allowed IP changes.
- Notification Type creation, update, enable/disable, and deletion (including cascade-deleted routes).
- Integration creation, credential/config update, enable/disable, and deletion (including cascade-deleted routes and affected route caches).
- Route creation, update, enable/disable, and deletion.

Failure handling (multi-instance safe):
- Centralize all cache key generation and invalidation in a dedicated `ConfigCacheService` (never duplicate key strings across controllers/services).
- Make invalidation idempotent and handle Redis errors explicitly.
- If Redis invalidation still fails after retries following a MongoDB mutation, **do not claim clean success** and **never fall back to serving stale in-memory data**: surface an explicit partial-failure operational error to the admin directing them to retry or run **Flush Config Cache** in `/admin/settings`.
- **Flush Config Cache** scans and deletes only `devrelay:config:v1:*` keys (never `FLUSHDB`).

### Redis Outage Behavior

- If Redis is unavailable, `POST /api/v1/notifications` returns `503 Service Unavailable` and never reports a request as accepted.
- Never fall back to storing Notification payloads in MongoDB.
- On Redis recovery, the configuration cache repopulates cleanly from MongoDB.
- Flushing `devrelay:config:v1:*` never deletes or corrupts MongoDB configuration, BullMQ jobs, admin sessions, or rate limits.

### Required Cache Tests

Test:
- Cache hit avoids a MongoDB read.
- Cache miss loads from MongoDB and populates Redis (and concurrent misses deduplicate).
- TTL expiration causes a fresh MongoDB read.
- Project update invalidates Project cache.
- API key rotation/revocation invalidates old `apiKeyId` cache immediately.
- Project disablement takes effect without serving stale enabled state.
- Notification Type toggle and deletion invalidate relevant type and route cache.
- Route toggle takes effect immediately.
- Integration credential update invalidates cached encrypted credentials.
- Integration disablement/deletion prevents further sends in the worker right before Provider call.
- Flushing `devrelay:config:v1:*` repopulates from MongoDB without touching BullMQ/session/rate-limit keys.
- Redis invalidation errors surface explicit operational errors rather than silent success.

## 7. API Requirements

### Authentication

Header:

`Authorization: Bearer dr_live_<keyId>.<secret>`

Implement a Project API Key Guard:
- Parse `dr_live_<keyId>.<secret>`; reject malformed headers with `401 Unauthorized`.
- Look up Project by `apiKeyId` (via config cache / MongoDB); reject unknown or revoked keys with `401 Unauthorized`.
- Verify `<secret>` against `apiKeyHash` using peppered HMAC-SHA256 and constant-time comparison (`401 Unauthorized` on mismatch).
- Verify Project `enabled === true` (`403 Forbidden` if disabled).
- Enforce optional IP/CIDR allowlist using Express `req.ip` governed by `TRUST_PROXY` (`403 Forbidden` if disallowed).
- Attach authenticated Project context to the request.
- Never allow Project credentials to access `/admin/*` endpoints.

### Send Notification

Endpoint: `POST /api/v1/notifications`

Example request:

```json
{
  "type": "server_error",
  "title": "Booking API Error",
  "message": "Unable to create booking",
  "priority": "high",
  "metadata": {
    "endpoint": "/api/v1/bookings",
    "error": "MongoNetworkTimeoutError"
  }
}
```

Validation rules (`class-validator` + body parser limit):
- Max JSON body size: **16 KB** (configurable via env).
- `type` (required): string matching `^[a-z0-9][a-z0-9._-]{0,63}$`.
- `title` (required): non-empty string, max **200** characters.
- `message` (required): non-empty string, max **4,000** characters.
- `priority` (optional): enum `low | normal | high | critical`, defaults to `normal`.
- `metadata` (optional): flat key-value object of `string | number | boolean` values only (no nested objects/arrays), max **20** entries, key ≤ 64 chars, string value ≤ 500 chars.

Response behavior:
- Unregistered `type` key for this Project → auto-registered, then **`202 Accepted`** with `queued: 0` and `typeRegistered: true`; **`422`** if the Project is at `MAX_NOTIFICATION_TYPES_PER_PROJECT`.
- Registered `type` with `enabled: false`, OR no enabled Routes/Integrations → **`202 Accepted`**:
  ```json
  {
    "success": true,
    "message": "No enabled delivery routes",
    "queued": 0
  }
  ```
- One or more eligible Integrations enqueued → **`202 Accepted`**:
  ```json
  {
    "success": true,
    "message": "Notification accepted",
    "queued": 2
  }
  ```
- Redis unavailable → **`503 Service Unavailable`**. Never report a request as accepted if enqueueing failed.

### Notification Type Registration

Endpoints:
- `POST /api/v1/notification-types`
- `GET /api/v1/notification-types`

Example `POST /api/v1/notification-types` request:

```json
{
  "key": "booking_failed",
  "name": "Booking Failed",
  "description": "Booking failures"
}
```

Behavior:
- Automatically associate with the authenticated Project.
- Validate `key` against `^[a-z0-9][a-z0-9._-]{0,63}$`.
- Create with `enabled: true` and zero Routes; return **`201 Created`**.
- If `(projectId, key)` already exists, return **`409 Conflict`**.
- Projects must never be able to view or modify Routes or Integrations through the Project API.

### Health Check

Endpoint: `GET /health`

- Reports MongoDB and Redis readiness (`200 OK` when both are healthy, `503 Service Unavailable` otherwise) for Docker/orchestrator healthchecks.
- Never exposes secrets, credentials, or internal counts.

## 8. BullMQ

Queue name: `devrelay-notifications` (using isolated BullMQ Redis prefix, e.g., `devrelay:bull`).

Job name: `deliver-notification`

Create one Delivery job per eligible Integration.

Job payload:
- `projectId`
- `projectName`
- `notificationType`
- `integrationId`
- `notification` (`title`, `message`, `priority`, `metadata`)

Job priority mapping (BullMQ lower number = higher priority):
- `critical` → `1`
- `high` → `2`
- `normal` → `3`
- `low` → `4`

Configuration:
- `attempts: 3`
- Exponential backoff with initial delay `2000` ms (for 5xx / network / timeout errors)
- `removeOnComplete: true`
- `removeOnFail: true`
- Configurable worker concurrency
- Graceful shutdown
- Redis connection configuration and outage handling

Failure handling inside the worker:
- If the target Integration is missing or `enabled === false` at execution time: drop cleanly without retrying.
- Permanent `4xx` responses (non-429, e.g., `400`, `401`, `403`, `404`): throw BullMQ `UnrecoverableError` so the job fails and prunes immediately without burning retries.
- `429 Too Many Requests`: honor the Provider's `Retry-After` header (capped at 60 seconds) via BullMQ delayed retry (`job.moveToDelayed` + `DelayedError`).
- `5xx`, network errors, and timeouts: throw retryable error for standard exponential backoff.

Do not persist Delivery history in MongoDB. Do not log full job payloads. Do not retain failed Notification payloads indefinitely.

## 9. Provider Architecture

Create a `NotificationProvider` interface implementing an asynchronous `send(input)` method, and a `ProviderRegistry` resolving Providers by `integration.provider`.

Shared Provider requirements:
- Enforce a **10-second HTTP timeout** on all outbound webhook requests.
- Enforce HTTPS and allowed Provider hostnames (`discord.com`, `discordapp.com` for Discord; `hooks.slack.com` for Slack; overridable only in non-production via `ALLOW_CUSTOM_WEBHOOK_HOSTS=true`).
- Classify HTTP responses consistently (`2xx` success, `429` rate-limited with `Retry-After`, non-429 `4xx` permanent/unrecoverable, `5xx`/network/timeout transient/retryable).
- Never log webhook URLs or full Notification payloads.
- Keep Provider implementations independent of routing and BullMQ logic so both the worker and the synchronous admin **Test integration** flow reuse them directly.

### Discord Provider

Support:
- Webhook URL (from decrypted credentials)
- Optional custom `username` and `avatarUrl` (from `config`)
- Notification `title`, `message`, `projectName`, `notificationType`, `priority` (mapped to embed color), and flat `metadata` (rendered as embed fields)
- Discord embeds with safe length compliance

### Slack Provider

Support:
- Incoming Webhook URL (from decrypted credentials)
- Notification `title`, `message`, `projectName`, `notificationType`, `priority` (mapped to visual badge/header), and flat `metadata` (rendered in Block Kit fields)
- Slack Block Kit blocks, safely splitting/truncating `message` content above Slack's 3,000-character section block limit so valid DevRelay payloads (up to 4,000 chars) never trigger Slack `400` errors

## 10. Admin Authentication

Implement a single-admin login system:
- Login page (`/admin/login`) and logout (`POST /admin/logout`)
- Redis-backed Express sessions under `devrelay:session:` (multi-instance safe)
- Single bootstrapped admin account stored in `admin_users` (seeded from env vars only when the collection is empty)
- Password hashing using Argon2 or bcrypt
- HTTP-only, SameSite (`lax`), and `Secure` (in production) session cookies
- Session expiration
- CSRF protection on all mutating admin routes (synchronizer token or double-submit CSRF — do not use deprecated `csurf`)
- Per-IP login rate limiting (Redis-backed)
- No public admin registration

## 11. Admin Dashboard

Build the dashboard using NestJS controllers and EJS templates with **locally hosted Bootstrap 5** under `src/public` (strict Helmet CSP: `default-src 'self'`, no inline scripts). Create a reusable EJS layout and partials.

### Dashboard (`/admin/dashboard`)

Display:
- Project counts & enabled Project counts
- Integration counts & enabled Integration counts
- Notification Type counts
- Enabled Route counts
- Live queue status summary

Do not display Notification history, Delivery history, success-rate history, or historical Notification counts.

### Projects (`/admin/projects`)

Implement:
- Project listing & search
- Create Project (auto-generates initial API key and shows raw key **once** in a flash banner on redirect)
- Edit Project
- Enable/disable Project
- Rotate API key (immediate cutover, show new key once)
- Revoke API key (clears key; allows regenerating a new key later)
- Delete Project (confirmation modal, cascades Notification Types & Routes + cache invalidation)
- Project details page
- Notification Type management (create, edit, enable/disable, delete with cascade)
- IP/CIDR allowlist management

### Integrations (`/admin/integrations`)

Implement:
- Integration listing
- Create Integration (Discord / Slack, with HTTPS + host allowlist validation)
- Edit Integration (blank webhook URL keeps existing encrypted credential; never render decrypted secrets)
- Enable/disable Integration
- Delete Integration (confirmation modal, cascades Routes + cache invalidation)
- **Test integration**: invokes the Provider **synchronously** (bypassing BullMQ, 10s timeout) and renders immediate sanitized pass/fail feedback in a flash message

### Notification Routing (`/admin/routing`)

Create a routing matrix:
- Project selector
- Rows: Notification Types
- Columns: Integrations (clearly indicating disabled Integrations)
- Each cell allows independently toggling the Route (POST + CSRF)

### Queue Status (`/admin/queue`)

Display live BullMQ state:
- Waiting
- Active
- Delayed
- Failed
- Completed
- Redis connection status

Include an inline notice explaining that `Completed` and `Failed` counts normally read `0` because jobs are pruned immediately under the no-storage policy ([ADR 0001](./docs/adr/0001-no-notification-storage-and-immediate-job-pruning.md)). Do not implement historical analytics.

### Settings (`/admin/settings`)

Implement (without any `settings` MongoDB collection):
- Admin password management (change password for the bootstrapped admin account)
- Read-only runtime configuration overview (cache TTLs, queue concurrency, rate-limit thresholds, payload cap, MongoDB/Redis health)
- Operational **"Flush Config Cache"** button (POST + CSRF) that deletes only `devrelay:config:v1:*` keys

## 12. Admin Routes

Implement routes for:
- Admin login & logout
- Dashboard
- Projects (list, details, create, update, enable/disable, rotate/revoke/regenerate API key, delete)
- Notification Types (create, update, enable/disable, delete)
- Integrations (list, create, update, synchronous test, enable/disable, delete)
- Notification Routing (matrix view, Route toggle)
- Queue status
- Settings (view, change admin password, flush config cache)

Protect all admin routes (except login) with an admin authentication guard. Protect all mutating admin operations with CSRF protection and use `POST` for mutations.

## 13. Folder Structure

Organize the application into modular NestJS modules:
- `admin-auth`
- `projects`
- `notification-types`
- `notifications`
- `integrations`
- `routing`
- `queue`
- `cache` (centralized `ConfigCacheService`)
- `dashboard`
- `health`
- `common`
- `config`

Organize schemas, DTOs, controllers, services, providers, guards, and modules logically.

Create EJS views under `src/views` with reusable partials for:
- Navbar
- Sidebar
- Flash messages
- Forms
- Tables
- Footer
- Layout

Serve static assets (including locally copied/bundled Bootstrap 5 CSS/JS and minimal external dashboard JS) from `src/public`. Keep the architecture clean without unnecessary abstraction.

## 14. Security

Implement:
- Helmet with strict CSP (`default-src 'self'`, no inline scripts)
- CSRF protection on all mutating admin routes
- Three Redis-backed rate-limit buckets (`devrelay:ratelimit:`, env-configurable):
  1. Per-Project on authenticated `/api/v1/*` (default `120 req / 60s`)
  2. Per-IP on unauthenticated/invalid-key `/api/v1/*` (default `60 req / 60s`)
  3. Per-IP on `POST /admin/login` (default `10 attempts / 15 min`)
- Strict `class-validator` DTO validation (`whitelist: true`, `forbidNonWhitelisted: true`)
- Configurable JSON body limit (`16 KB` default for Notification API)
- Peppered HMAC-SHA256 API key hashing with constant-time compare
- Versioned AES-256-GCM Integration credential encryption (`v1:<iv>:<authTag>:<ciphertext>`)
- Strict HTTPS + Provider host allowlist for webhook URLs (SSRF protection)
- Argon2/bcrypt admin password hashing
- Exact IP + IPv4/IPv6 CIDR allowlist support governed by explicit `TRUST_PROXY` (default `false`)
- Safe EJS output escaping (`<%= %>`)
- Secure Redis-backed session cookies
- No secrets or full Notification payloads in logs or MongoDB

## 15. Environment Configuration

Provide `.env.example` and fail-fast schema validation on startup covering:
- `NODE_ENV`, `PORT`, `TRUST_PROXY` (default `false`)
- MongoDB URI (`MONGODB_URI`)
- Redis connection (`REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`)
- Isolated Redis prefixes (`REDIS_CACHE_PREFIX`, `REDIS_BULL_PREFIX`, `REDIS_SESSION_PREFIX`, `REDIS_RATELIMIT_PREFIX`)
- Configuration cache TTLs (`CACHE_TTL_SENSITIVE_SECONDS=60`, `CACHE_TTL_STANDARD_SECONDS=300`)
- Session configuration (`SESSION_SECRET`, `SESSION_MAX_AGE_MS`)
- Admin bootstrap (`ADMIN_BOOTSTRAP_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD`)
- Cryptographic keys (`ENCRYPTION_KEY` — validated 32-byte key; `API_KEY_PEPPER`)
- Queue concurrency (`QUEUE_CONCURRENCY`) and HTTP timeout (`PROVIDER_TIMEOUT_MS=10000`)
- Notification payload size limit (`NOTIFICATION_MAX_BODY_BYTES=16384`)
- Rate limits (Project API, unauthenticated API IP, admin login IP)
- Non-production test flag (`ALLOW_CUSTOM_WEBHOOK_HOSTS=false`, rejected if `true` in production)

Never commit secrets.

## 16. Testing

Implement unit tests and **real-backend E2E tests** (running against real MongoDB and Redis via Docker Compose test profile or configurable test URIs so cache invalidation, BullMQ pruning, and MongoDB collection checks are genuinely verified).

Test:
- Project creation (including auto-generated one-time API key), update, enable/disable, and hard delete cascade
- Structured API key generation, validation, constant-time mismatch, rotation (immediate cutover), revocation, and regeneration
- IP/CIDR allowlist enforcement (IPv4 + IPv6) and `TRUST_PROXY` behavior
- Notification Type registration (`201`), duplicate registration (`409`), listing, toggle, and delete cascade
- Notification API: `202` + `typeRegistered` auto-registration on unknown type (`422` at the cap), `202` with `queued: 0` on disabled type or no enabled routes, `202` with `queued: N` on eligible routes, `403` on disabled Project, `503` on Redis outage
- Payload validation (`title`/`message` bounds, `priority` enum, flat `metadata` constraints, 16 KB body cap)
- Routing resolution, independent Route toggles, and in-flight Delivery consistency boundary
- Redis configuration cache hit/miss, singleflight deduplication, TTL expiration, synchronous invalidation on all mutations, partial-failure error handling, and isolated Flush Config Cache (`devrelay:config:v1:*` only)
- Integration CRUD, AES-256-GCM encryption/decryption, blank-field credential preservation on edit, SSRF host rejection, delete cascade, and synchronous Test integration
- Discord and Slack Providers (embed/block formatting, >3000-char Slack message handling, 10s timeout, 5xx retry, non-429 4xx `UnrecoverableError`, 429 `Retry-After` delayed retry)
- BullMQ retries, priority ordering, and job cleanup
- Rate limiting across all three Redis buckets
- Admin authentication, CSRF protection, password change, and `GET /health`

### Mandatory No-Storage Tests

Verify against real MongoDB and Redis that:
- Only allowed MongoDB collections exist (`projects`, `notification_types`, `integrations`, `notification_routes`, `admin_users`).
- No `notification_events`, `notification_deliveries`, `notification_history`, or `failed_notifications` collections exist.
- Notification content is never persisted in MongoDB.
- Completed BullMQ jobs are removed immediately.
- Exhausted failed BullMQ jobs (and unrecoverable 4xx jobs) are removed immediately.

## 17. Documentation & Docker Deployment

Provide:
- Multi-stage non-root `Dockerfile` (Node LTS + pnpm)
- `docker-compose.yml` running DevRelay, MongoDB, and Redis with healthchecks (and optional test profile for real-backend E2E runs)
- `README.md` covering:
  - Project overview (linking `GLOSSARY.md` and `docs/adr/`)
  - Architecture & multi-instance Redis design
  - Prerequisites, installation, and development setup
  - Environment configuration
  - Docker setup & `GET /health`
  - API documentation (`POST /api/v1/notifications`, `POST/GET /api/v1/notification-types`, API key usage)
  - Integration setup (Discord & Slack, SSRF host rules)
  - Routing configuration & consistency boundary
  - Queue, retry, and immediate job-pruning behavior
  - Security & cache operations (including Flush Config Cache)
  - Testing (unit + real-backend E2E + mandatory no-storage tests)
  - Deployment
  - Example integration code for a NestJS project sending Notifications to DevRelay

## 18. Implementation Process

Do not attempt to generate the entire application in one uncontrolled step. Work in phases:

**Phase 1:**
- Initialize NestJS project with pnpm (latest/LTS packages)
- Configure MongoDB, Redis, and fail-fast environment validation
- Create base module structure and `GET /health`

**Phase 2:**
- Admin authentication (single bootstrapped admin, Redis sessions, CSRF)
- EJS layout/partials and locally hosted Bootstrap 5 under `src/public` with strict Helmet CSP

**Phase 3:**
- Project CRUD, structured API key generation/rotation/revocation, IP/CIDR allowlist, cascade delete
- Centralized `ConfigCacheService`

**Phase 4:**
- Notification Type management (admin UI + `POST/GET /api/v1/notification-types`)

**Phase 5:**
- Integration schema, `v1:` AES-256-GCM encryption, SSRF host validation, Integration CRUD with blank-keeps-credential edit and cascade delete

**Phase 6:**
- Provider abstraction/registry, Discord Provider, and synchronous Discord test-integration flow

**Phase 7:**
- Slack Provider (including >3000-char safe Block Kit formatting) and synchronous Slack test-integration flow

**Phase 8:**
- Routing configuration, Routing matrix UI, and cache invalidation

**Phase 9:**
- `POST /api/v1/notifications`, Project API key guard, payload DTO validation, and Redis rate limiting

**Phase 10:**
- BullMQ queue, Delivery processor, worker-time Integration consistency check, retry / `429 Retry-After` / `4xx UnrecoverableError` logic, and immediate job cleanup

**Phase 11:**
- Dashboard, live Queue Status (with no-storage note), and Settings (password change, read-only runtime summary, isolated Flush Config Cache)

**Phase 12:**
- Security hardening, full unit + real-backend E2E + mandatory no-storage tests, documentation (`README.md`), `Dockerfile`, and `docker-compose.yml`

Before starting implementation:
1. Review the current repository, `GLOSSARY.md`, and `docs/adr/`.
2. Identify existing dependencies and infrastructure.
3. Avoid unnecessary dependency upgrades.
4. Present a brief implementation plan.
5. Implement incrementally.
6. Run tests after each phase.
7. Report completed work, files changed, tests run, and outstanding issues.
8. Do not silently violate any architectural constraint or ADR.

## 19. Final Acceptance Criteria

The application is complete when:
- An admin can log in (Redis-backed session) and change their password.
- An admin can create, update, enable/disable, and hard-delete Projects (with cascade cleanup).
- Each Project auto-generates a structured `dr_live_<keyId>.<secret>` API key shown once, and supports rotation (immediate cutover), revocation, and regeneration.
- Projects can register Notification Types (`201` / `409`) and list them via API.
- Admin can manage Notification Types and configure Discord and Slack Integrations with encrypted credentials and SSRF host validation.
- Admin can test Integrations synchronously with immediate sanitized feedback.
- Admin can enable/disable Routes independently in the routing matrix.
- Projects can send Notifications through `POST /api/v1/notifications` (unknown type auto-registered with zero Routes, `202` `queued: 0` disabled type / no routes, `202` `queued: N` accepted, `503` Redis down).
- Deliveries are queued through BullMQ with priority mapping and processed asynchronously with worker-time Integration re-checks.
- Multiple Integrations can receive Deliveries for the same Notification without one failure blocking another.
- Transient failures retry with exponential backoff, `429` honors `Retry-After`, permanent `4xx` fails fast, and completed/exhausted jobs are pruned immediately.
- No Notification content or Delivery history is ever stored in MongoDB, and only the five allowed collections exist.
- The admin dashboard is server-rendered with EJS and local Bootstrap 5 under a strict Helmet CSP.
- The application is multi-instance safe via Redis, tested against real MongoDB and Redis, documented, and Docker-ready.

## Package Policy

All packages will be latest and LTS. Strictly follow the no-notification-storage architecture throughout the implementation.
