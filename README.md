# DevRelay

A self-hosted notification hub for engineering teams. Your services send **Notifications** to one REST API with a per-**Project** API key; DevRelay routes each one to Discord and Slack **Integrations** chosen by an admin, asynchronously, with retries — and **never stores Notification content**.

- One webhook vault instead of Discord/Slack URLs scattered across every repo's env.
- Mute or re-route alert categories from a dashboard, with no deploys and no errors in the calling service.
- Callers get `202 Accepted` in milliseconds; provider latency, rate limits and outages are absorbed by a BullMQ queue.
- No payload retention: MongoDB holds configuration only, and finished jobs are deleted from Redis immediately.
- **Email and SMS too:** any Project can send email with attachments over its own SMTP accounts, and SMS through an HTTP gateway, with one API call. These **Messages** are kept in a 30-day log (without attachment files) so you can answer "did it go out?" ([ADR 0005](docs/adr/0005-message-log-for-email-and-sms.md)).

Vocabulary used throughout (Project, Notification Type, Provider, Channel, Integration, Integration Key, Route, Notification, Delivery, Message) is defined in [GLOSSARY.md](GLOSSARY.md).

---

## Contents

- [Architecture](#architecture)
- [Quick start (Docker)](#quick-start-docker)
- [Local development](#local-development)
- [Configuration](#configuration)
- [Admin dashboard](#admin-dashboard)
- [Setting up Discord and Slack Integrations](#setting-up-discord-and-slack-integrations)
- [REST API](#rest-api)
- [Email and SMS](#email-and-sms)
- [Deployments](#deployments)
- [Users and permissions](#users-and-permissions)
- [NestJS client example](#nestjs-client-example)
- [Routing and the in-flight consistency boundary](#routing-and-the-in-flight-consistency-boundary)
- [Queue, retries and immediate pruning](#queue-retries-and-immediate-pruning)
- [Security](#security)
- [Testing](#testing)
- [Architecture decisions](#architecture-decisions)

---

## Architecture

DevRelay is a single NestJS application (a modular monolith) that serves the REST API, the server-rendered admin UI, and an in-process BullMQ worker. It keeps no process-local state, so you can run several replicas behind a load balancer.

```
 your services ──Bearer dr_live_…──▶ POST /api/v1/notifications
                                           │  validate · auth · resolve Routes (cached)
                                           ▼
                                  BullMQ  devrelay-notifications
                                  (one Delivery job per Integration)
                                           │  worker re-checks Integration, decrypts webhook
                                           ▼
                                  Discord embed / Slack Block Kit

 your services ──Bearer dr_live_…──▶ POST /api/v1/emails · POST /api/v1/sms
                                           │  validate · pick Integration (key or Project default)
                                           │  write Message log entry
                                           ▼
                                  BullMQ  devrelay-messages
                                  (one job per email, one per phone number)
                                           │  worker re-checks Integration, decrypts secrets
                                           ▼
                                  SMTP server / SMS gateway
```

| Store   | Holds                                                                                       |
| ------- | ------------------------------------------------------------------------------------------- |
| MongoDB | Configuration — `projects`, `notification_types`, `integrations`, `notification_routes`, `admin_users`, `app_settings` — plus `messages`, the email and SMS log, whose entries expire after `MESSAGE_LOG_RETENTION_DAYS` (ADR 0005). Never any Notification content. |
| Redis   | Ephemeral runtime state in four isolated namespaces: BullMQ (`devrelay:bull`), config cache (`devrelay:config:v1:*`), admin sessions (`devrelay:session:`), rate limits (`devrelay:ratelimit:`), password reset links (`devrelay:auth:reset*`, hashed, 60 minutes) |

Modules under [`src/`](src): `config` (fail-fast env validation), `cache` (cache-aside + singleflight), `admin-auth` (sign-in, sessions, access checks), `users` (Users, invitations, password reset, Account), `projects`, `notification-types`, `integrations` (AES-256-GCM, SSRF guard), `providers` (Discord/Slack formatting and HTTP, SMTP, SMS gateway), `routing`, `notifications` (ingestion API), `queue` (producer + worker), `messages` (email/SMS API, log, queue and worker, admin pages), `dashboard`, `settings`, `health`.

## Quick start (Docker)

Requires Docker with Compose v2.

```bash
cp .env.docker.example .env.docker
# fill in SESSION_SECRET, ADMIN_BOOTSTRAP_PASSWORD, API_KEY_PEPPER,
# and ENCRYPTION_KEY (exactly 64 hex chars: openssl rand -hex 32)
docker compose --env-file .env.docker up -d --build
curl localhost:3000/api/health   # {"status":"ok","services":{"mongodb":"up","redis":"up"}}
```

Open `http://localhost:3000/` and sign in with the bootstrap admin credentials.

- The image is multi-stage, runs as the non-root `node` user, and has a `HEALTHCHECK` on `GET /api/health`. Compose waits for healthy MongoDB and Redis before starting DevRelay.
- **HTTPS:** with the default `NODE_ENV=production`, the session cookie is `Secure`, so the admin UI must be served over HTTPS. Put DevRelay behind a TLS-terminating reverse proxy and set `TRUST_PROXY=1`. For a quick plain-HTTP try-out on `localhost` only, set `NODE_ENV=development` in `.env.docker`.
- **MongoDB image:** Compose defaults to `mongo:7.0`, because current `mongo:8` builds refuse to start on Linux kernels 6.19–7.0.13 ([SERVER-121912](https://jira.mongodb.org/browse/SERVER-121912)), which includes recent Docker Desktop VMs. On an unaffected host you can set `MONGO_IMAGE=mongo:8`.

## Local development

Prerequisites: Node.js 26 LTS, pnpm 10, MongoDB 7+, and Redis 7+ running locally.

```bash
pnpm install
cp .env.example .env        # NODE_ENV=development; edit secrets as needed
pnpm start:dev              # http://localhost:3000/
```

On first boot, if `admin_users` is empty, Dev Pulse creates the first Owner from `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_PASSWORD`; sign in with that email. Change the password under **Account** and invite everyone else from **Users**. There is no public registration.

`pnpm build` compiles `src/` to CommonJS in `dist/`, and `pnpm start:prod` runs it. EJS views and Bootstrap assets are read from `src/views` and `src/public` at runtime.

## Configuration

DevRelay validates all environment variables at startup and refuses to boot if a required secret is missing or a setting is unsafe.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development` \| `production` \| `test`. Production enables Secure cookies and `upgrade-insecure-requests`. |
| `PORT` | `3000` | |
| `TRUST_PROXY` | `false` | Express `trust proxy`. Leave `false` unless behind a proxy you control; otherwise clients can spoof `X-Forwarded-For` and bypass IP allowlists and rate limits. Use a hop count (`1`) or subnet. |
| `MONGODB_URI` | — required | |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` / `REDIS_DB` | `127.0.0.1` / `6379` / — / `0` | |
| `REDIS_CACHE_PREFIX` | `devrelay:config:v1:` | **Flush Config Cache** deletes only this prefix (SCAN + DEL, never `FLUSHDB`). |
| `REDIS_BULL_PREFIX` / `REDIS_SESSION_PREFIX` / `REDIS_RATELIMIT_PREFIX` | `devrelay:bull` / `devrelay:session:` / `devrelay:ratelimit:` | |
| `CACHE_TTL_SENSITIVE_SECONDS` | `60` | Projects, API-key lookups, Integrations. |
| `CACHE_TTL_STANDARD_SECONDS` | `300` | Notification Types and Routes. |
| `SESSION_SECRET` | — required | ≥ 16 chars. |
| `SESSION_MAX_AGE_MS` | `86400000` | |
| `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_PASSWORD` | — / required | The first Owner, created only when there are no Users. The email is required then. Password ≥ 8 chars. |
| `ADMIN_BOOTSTRAP_USERNAME` | — | Older installs only: on startup, the account with this username gets `ADMIN_BOOTSTRAP_EMAIL`. |
| `APP_URL` | — | The address people open Dev Pulse at, e.g. `https://pulse.example.com`. Links in invitation and password reset emails are built from it, never from the request's `Host` header. https only, unless it is `localhost`. Without it, account email is off. |
| `ENCRYPTION_KEY` | — required | AES-256-GCM key: exactly 32 bytes (64 hex chars or 32 raw chars). Losing it makes stored webhook URLs unrecoverable. |
| `API_KEY_PEPPER` | — required | ≥ 16 chars. HMAC pepper for API keys; changing it invalidates every key. |
| `QUEUE_CONCURRENCY` | `5` | Deliveries processed in parallel per replica. |
| `PROVIDER_TIMEOUT_MS` | `10000` | Outbound Discord/Slack timeout, also used by **Test integration**. |
| `NOTIFICATION_MAX_BODY_BYTES` | `16384` | JSON body cap; larger bodies get `413`. |
| `RATE_LIMIT_PROJECT_PER_MINUTE` | `120` | Per authenticated Project on `/api/v1/*`. |
| `RATE_LIMIT_UNAUTH_PER_MINUTE` | `60` | Per IP on failed/unauthenticated `/api/v1/*`. |
| `RATE_LIMIT_LOGIN_PER_15MIN` | `10` | Per IP on `POST /login`. |
| `MAX_NOTIFICATION_TYPES_PER_PROJECT` | `100` | Cap on Notification Types per Project. Sending a new type key past the cap returns `422`. |
| `ALLOW_CUSTOM_WEBHOOK_HOSTS` | `false` | Testing only: lifts the webhook host allowlist, and lets SMTP and SMS Integrations use private hosts, any port and plain `http://`. **Startup fails if `true` with `NODE_ENV=production`.** |
| `MESSAGE_LOG_RETENTION_DAYS` | `30` | How long email and SMS Messages stay in the log. Applies to new Messages. |
| `EMAIL_MAX_BODY_BYTES` | `15728640` | JSON body cap for `POST /api/v1/emails` only (base64 attachments are about 4/3 of the file size). |
| `EMAIL_MAX_ATTACHMENT_BYTES` | `10485760` | Total decoded size of one email's attachments, for the API and Compose. |
| `SMTP_TIMEOUT_MS` | `30000` | SMTP connection and socket timeout. |
| `DEPLOY_STEP_TIMEOUT_MS` | `1800000` | Longest one Deployment step (clone, build, image transfer, deploy) may run. |
| `DEPLOY_LOG_MAX_BYTES` | `2097152` | Stored log per Deployment; when longer, the start and the end are kept. |
| `DEPLOYMENTS_KEEP_PER_SERVICE` | `50` | Older Deployments of a Project's App are deleted. (The name is kept from when Apps were Services.) |
| `SSH_CONNECT_TIMEOUT_MS` | `15000` | SSH connection timeout to Servers. |
| `CERTBOT_EMAIL` | — | Default email for Let's Encrypt expiry notices; the certificate form can override it. |
| `CLOUDFLARE_API_URL` | `https://api.cloudflare.com/client/v4` | Cloudflare API address. Only tests change it; anything but https is refused unless it is `127.0.0.1` or `localhost`. |

See [`.env.example`](.env.example) for a complete file.

## Admin dashboard

| Page | Purpose |
| --- | --- |
| **Dashboard** | Live counts (Projects, Integrations, Notification Types, enabled Routes, Messages in the last 24 h) and a live queue summary. No Notification history or analytics, by design. |
| **Projects** | Create, search, edit, tag (one tag each; type a new name to create it), enable/disable, set an IP/CIDR allowlist, rotate/revoke/regenerate the API key, manage Notification Types, hard-delete (cascades Types and Routes, and unassigns the Project from its Integrations). The list has a **List** view and a **By tag** view that groups Projects under their tag. A Project's page has an Overview tab and, once deployment is set up, its App tabs (App, with where each domain's DNS points; Deployments; container logs; Env Files; repos; compose file; git webhook; deploy settings) with **Deploy**, **Redeploy**, **Rollback** and **Stop**. |
| **Integrations** | Create Discord/Slack, Email (SMTP) and SMS gateway Integrations and assign each to one or more Projects, edit (leave the URL blank to keep the stored credential; unticking a Project deletes its Routes to the Integration), enable/disable, **Test integration**, hard-delete (cascades Routes). |
| **Routing Matrix** | Pick a Project: its Notification Types are rows, the chat Integrations assigned to it are columns; every cell is an independent Route toggle. Disabled Integrations are marked. Email and SMS Integrations have no Routes. |
| **Messages** | The email and SMS log: filter by Project, channel and status, search by recipient, open a Message to see its headers, bodies (HTML shown as escaped source), attachment names and error, and **Retry** a failed one. **Send email** / **Send SMS** open Compose, which sends through a Project's Integration exactly as the API does. |
| **Deployments** | The global queue (one running at a time; Cancel or Remove), history with filters, and a page per Deployment with live log, steps and per-server status. |
| **Servers** | Add a machine over SSH, pin its host key, check its tools (Docker, Compose, git, nginx, certbot), list its containers. SSH Keys are managed from here. |
| **Terminal** | Open a shell on any connected Server in the browser (xterm.js over a WebSocket, SSH with Dev Pulse's key). Closes after 30 minutes without input, after 12 hours, or when you sign out. |
| **SSH keys** | Generate or import keys, see what uses each one, delete unused keys. Pasting your own key also works straight from the Add server form. |
| **Nginx** | Scan servers for nginx site files and certbot certificates, create a site from a template, edit, enable, disable or delete with `nginx -t`, and get, renew or delete certificates. |
| **DNS** | Cloudflare API tokens and the zones each can see. Open a zone to list, filter, add, edit and delete its DNS records. |
| **Queue Status** | Live BullMQ Waiting / Active / Delayed / Failed / Completed counts for the notifications, messages and deployments queues, and Redis status. |
| **Users** | Invite people by email with a Role and per-Area access, edit or remove them, resend an invitation, send a password reset link. |
| **Settings** | Read-only runtime config, MongoDB/Redis health, which Email Integration sends account email, **Flush Config Cache**. |
| **Account** | Your name, email and password, your authenticator (new recovery codes, move to a new phone), and **Sign out other sessions**. Linked from your name in the sidebar. |

All mutating actions are CSRF-protected `POST`s; destructive ones go through a confirmation modal. If a MongoDB write succeeds but the Redis cache invalidation fails (after 3 retries), the UI shows a partial-failure warning and asks you to retry or flush the config cache. It never reports a clean success in that case.

## Setting up Discord and Slack Integrations

An **Integration** is one webhook destination, assigned to one or more Projects. Only those Projects see it in the Routing Matrix and can route to it, so each Project can have its own Slack and Discord channels, or share one. Create at least one Project first.

**Discord**

1. In Discord: *Server Settings → Integrations → Webhooks → New Webhook*, pick the channel, then **Copy Webhook URL** (`https://discord.com/api/webhooks/<id>/<token>`).
2. In DevRelay: *Integrations → New Integration*, provider **Discord**, paste the URL, and tick the Projects that use it. Optionally set the bot **username** and **avatar URL** shown on its messages. Bot identity is configured per Integration only; to show a different bot per Project, give each Project its own Integration.
3. Click **Test integration**. You get immediate pass/fail feedback (HTTP status or a sanitized reason).

Deliveries are rich embeds: title, message, Project, Type, priority (with a colour per priority), and metadata as fields. Mentions are disabled, so a Notification can never ping `@everyone`.

**Slack**

1. Create a Slack app at <https://api.slack.com/apps> → *Incoming Webhooks* → **Activate** → *Add New Webhook to Workspace*, then pick the channel and copy the URL (`https://hooks.slack.com/services/…`).
2. In DevRelay: *New Integration*, provider **Slack**, paste the URL, and tick the Projects that use it. Optionally set a bot **username** and either an **icon URL** or an **icon emoji** (`rocket` or `:rocket:`). Then **Test integration**.
   The bot section of the form follows the selected Provider. Slack applies these sender overrides only for legacy incoming webhooks or Slack apps granted the `chat:write.customize` scope. Other webhooks still post as the app. The Project-level bot identity is Discord-only.

Deliveries use Block Kit: header, Project/Type/priority badge, the message split across ≤ 3,000-char sections (so 4,000-char messages arrive intact), and metadata fields. `&`, `<` and `>` are escaped, so content cannot inject `<!channel>`.

**SSRF rules.** Webhook URLs must use `https://` and match the Provider's allowlist:

| Provider | Allowed hosts | Required path prefix |
| --- | --- | --- |
| Discord | `discord.com`, `discordapp.com` | `/api/webhooks/` |
| Slack | `hooks.slack.com` | `/services/` |

Outbound calls never follow redirects. A redirect is treated as a permanent failure, so a webhook cannot bounce DevRelay to an internal address. The allowlist can be lifted only with `ALLOW_CUSTOM_WEBHOOK_HOSTS=true` outside production; this is how the test suite points Integrations at a local server.

Webhook URLs are encrypted at rest (AES-256-GCM, `v1:<iv>:<tag>:<ciphertext>`, a fresh IV per write) and are never rendered back in the UI.

## REST API

Authenticate every request with the Project's key, shown **once** when the Project is created or the key is rotated:

```
Authorization: Bearer dr_live_<keyId>.<secret>
```

### `POST /api/v1/notifications`

```bash
curl -X POST https://devrelay.example.com/api/v1/notifications \
  -H "Authorization: Bearer $DEVRELAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
        "type": "deploy.failed",
        "title": "Deploy failed on main",
        "message": "Build #42 failed at step `migrate`.",
        "priority": "high",
        "metadata": { "region": "eu-west-1", "build": 42, "rollback": false }
      }'
```

| Field | Rules |
| --- | --- |
| `type` | Required. A Notification Type key, `^[a-z0-9][a-z0-9._-]{0,63}$`. An unknown key is auto-registered (see below). |
| `title` | Required, ≤ 200 chars. |
| `message` | Required, ≤ 4,000 chars. |
| `priority` | `low` \| `normal` (default) \| `high` \| `critical`. Drives Provider styling and queue order. |
| `metadata` | Optional flat object: ≤ 20 entries, keys ≤ 64 chars, values `string` (≤ 500 chars) \| `number` \| `boolean`. |

| Status | Meaning |
| --- | --- |
| `202` `{"status":"accepted","queued":N}` | N Deliveries were queued, one per eligible Integration. |
| `202` `{"status":"accepted","queued":0,"typeRegistered":true,…}` | The `type` key was new, so it was auto-registered. It has zero Routes, so nothing is delivered until an admin enables one in the Routing Matrix. |
| `202` `{"status":"accepted","queued":0,"message":"No enabled delivery routes"}` | The type is disabled, has no enabled Routes, or every routed Integration is disabled. This is not an error, so muting an alert never causes error storms in your service. |
| `400` | Validation failed (unknown fields are rejected). |
| `401` | Missing, malformed, unknown or revoked API key. |
| `403` | Project disabled, or the caller's IP is not in the Project's allowlist. |
| `413` | Body over `NOTIFICATION_MAX_BODY_BYTES`. |
| `422` | `type` is new and the Project already has `MAX_NOTIFICATION_TYPES_PER_PROJECT` types. |
| `429` | Rate limit exceeded; see `Retry-After` and the `X-RateLimit-*` headers. |
| `503` | Redis is unavailable. Nothing was queued, so retry later. DevRelay never claims acceptance it cannot honour. |

**Auto-registration.** The first Notification sent with an unknown `type` registers that Notification Type: enabled, named from the key (`deploy.success` → "Deploy Success"), marked `auto` in the admin UI, and with **zero Routes**. To silence a type, **disable** it. Deleting it does not work, because the next Notification recreates it. On the Project page, types are grouped by the key prefix before the first `.` (`deploy.success` and `deploy.failed` go under **deploy**; keys without a dot go under **other**).

### `POST /api/v1/notification-types`

Registers a Notification Type ahead of time with a chosen name and description (optional: sending a Notification registers it too). It starts **enabled with zero Routes**, so nothing is delivered until an admin wires it in the Routing Matrix.

```bash
curl -X POST …/api/v1/notification-types -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"key":"deploy.failed","name":"Deploy failed","description":"CI/CD failures"}'
```

Returns `201` with the created type, or `409` if the key already exists for this Project.

### `GET /api/v1/notification-types`

Lists the calling Project's types (`id`, `key`, `name`, `description`, `enabled`, timestamps). Projects can never view or change Routes or Integrations.

### `GET /api/health`

`200 {"status":"ok","services":{"mongodb":"up","redis":"up"}}` or `503` with `"status":"degraded"`. It exposes no secrets or counts.

## Email and SMS

A Project sends email and SMS through **Integrations** too, but with no Routes: the caller names the recipients on every request. A Project can have several accounts per channel (for example one SMTP server per school) and picks one per request by its **Integration Key**, or falls back to the Project's **Default Integration**.

### Setting up

1. *Integrations → New Integration*, provider **Email (SMTP)**. Give it a **Key** (`school-a-smtp`), the SMTP host, port and security (TLS on 465, STARTTLS on 587, or none), the username and password, and the From address and name. Tick the Projects that may send through it. SendGrid, Mailgun, SES and Google Workspace all work through their SMTP relays.
2. On the Integration page, **Test SMTP** connects and logs in; give a recipient to send a real test email. SMS Integrations have **Send test SMS**.
3. For SMS, choose **SMS (HTTP gateway)** and describe your gateway's request: URL, `GET` or `POST`, JSON or form body, and one `name=value` line per parameter, plus optional headers. Values are templates:

   | Placeholder | Value |
   | --- | --- |
   | `{to}` / `{to_digits}` | The number in E.164 (`+8801711000000`) / digits only (`8801711000000`) |
   | `{message}` | The SMS text |
   | `{senderId}` | The Integration's Sender ID |
   | `{secret.NAME}` | A secret from the Secrets box (`NAME=value` lines, encrypted at rest, never shown again) |

   Values are URL- or JSON-encoded to match where they go. Set **Success text** if your gateway answers `200` even when it refuses a message (for example `"status":"SUCCESS"`): a reply without it counts as a failure.
4. On the Project page, under **Email & SMS**, choose the default Email and SMS Integrations. The page also shows ready-made curl examples.

SMTP and SMS hosts must resolve to public addresses. SMTP ports are limited to 25, 465, 587 and 2525, and SMS gateways must use `https://`. These checks run when the Integration is saved and again before every send, and the connection goes to the address that was checked.

### `POST /api/v1/emails`

```bash
curl -X POST https://devrelay.internal/api/v1/emails \
  -H "Authorization: Bearer $DEVRELAY_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "integration": "school-a-smtp",
    "to": ["parent@example.com"], "cc": ["office@example.com"], "bcc": [],
    "replyTo": "office@example.com",
    "subject": "Report card",
    "text": "Hello, the report card is attached.",
    "html": "<p>Hello, the report card is attached.</p>",
    "attachments": [{ "filename": "report.pdf", "contentType": "application/pdf", "content": "<base64>" }]
  }'
# 202 {"status":"accepted","messageId":"6650…","integration":"school-a-smtp"}
```

- `integration` is optional; without it the Project's default Email Integration is used.
- At most 50 recipients across `to`, `cc` and `bcc`. `subject` is one line of at most 998 characters. Give `text`, `html` or both.
- At most 10 attachments and `EMAIL_MAX_ATTACHMENT_BYTES` in total. Filenames are cleaned (no paths), and executable types (`.exe`, `.bat`, `.cmd`, `.js`, `.vbs`, `.scr`, `.msi`, `.ps1`, `.jar` and similar) are refused.

### `POST /api/v1/sms`

```bash
curl -X POST https://devrelay.internal/api/v1/sms \
  -H "Authorization: Bearer $DEVRELAY_API_KEY" -H "Content-Type: application/json" \
  -d '{ "to": ["+8801711000000", "+8801811000000"], "message": "Your OTP is 4821" }'
# 202 {"status":"accepted","integration":"ssl-sms","messages":[{"messageId":"…","to":"+8801711000000"},…]}
```

- Numbers must be E.164 (spaces and dashes are removed first). At most 100 numbers; each becomes its own Message with its own status.
- `message` is at most 1,600 characters. `integration` works as for email.

### `GET /api/v1/messages/:id`

`200 {"id","channel","status","attempts","createdAt","sentAt"?,"error"?}` for the calling Project's own Messages; `404` otherwise. `status` is `queued`, `sending`, `sent` or `failed`. Recipients and content are never returned here, so a leaked key cannot read the log.

### Errors

| Status | When |
| --- | --- |
| `400` | Validation failed (addresses, numbers, subject, attachment type or count). |
| `401` | Missing, malformed, revoked or rotated API key. |
| `404` | `integration` names no Integration. |
| `413` | Body over `EMAIL_MAX_BODY_BYTES` (email) or `NOTIFICATION_MAX_BODY_BYTES` (SMS). |
| `422` | No default and no `integration`; or the Integration is disabled, of the other channel, or not assigned to the Project. |
| `429` / `503` | Rate limited / Redis unavailable, as for Notifications. If a Message cannot be queued it is logged as `failed` and the API answers `503`. |

### Delivery and retries

Queue `devrelay-messages`, separate from Notifications so large emails never hold up chat alerts. Up to 5 attempts with backoff (30 s, 1 min, 2 min, 4 min). SMTP `4xx` replies and connection errors are retried; `5xx` replies and failed logins fail at once. SMS gateways are classified like webhooks (`5xx`, `429` and timeouts retried; other `4xx` and redirects fail at once), and a reply without the Success text fails at once. Each attempt re-reads the Integration, so disabling or unassigning it stops queued Messages.

## Deployments

Dev Pulse also builds and deploys a Project's apps, Coolify-style, to your own servers over SSH. There is no agent and no registry: a **Server** only needs Docker with the Compose plugin (and git on build servers, nginx and certbot where you want them).

```
git push ─▶ webhook ─┐
Deploy button ───────┴▶ queue (one at a time) ─▶ build Server: git clone + docker compose build (or docker build)
                                                 │  docker save | gzip ─▶ Dev Pulse ─▶ docker load
                                                 └▶ each run Server: compose.yaml + .env, docker compose up, health check
```

### Setting up

Services were merged into Projects: a Project now has at most one App. On first start after the upgrade, existing Services move into their Projects automatically (see [ADR 0010](docs/adr/0010-one-deployable-app-per-project.md)).


1. **Servers → Add server.** Enter the address and user, then choose the SSH key. Either let Dev Pulse generate one and run the shown command on the server to authorise it, or choose **Paste an existing private key** and paste the key you already sign in with (no passphrase); it is stored encrypted and that step is skipped. Then **Read host key**. Compare the fingerprint with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server and pin it. The server is checked for Docker, Compose, git, nginx and certbot, and a run server for a writable deploy directory (default `/opt/devpulse`; the check creates it). A non-root user needs either passwordless sudo, with **sudo** turned on for the Server, or membership of the `docker` group plus its own deploy directory: run `sudo mkdir -p /opt/devpulse && sudo chown -R <user> /opt/devpulse` once, or pick a folder in its home.
2. **Project → Set up deployment.** On the Project's page, pick the repo's SSH URL and branch, a deploy key (add its public key to GitHub or GitLab as a read-only deploy key), where the compose file comes from, the build Server and one or more run Servers. A Project deploys one App; for an Nx or other monorepo, make one Project per app from the same repo. Extra repos (each with its own branch and key) are cloned into a folder of the main one.
3. **Compose tab.** Choose one:
   - **From the repo** (the default for new Apps). Dev Pulse reads `compose.yaml` or `docker-compose.yml` at the repo root, or the path you set, on every build. The app is the service with `build:`; when several services build images (an Nx repo), name the one this Project deploys. On the build server it runs `docker compose build <app>` next to your file, after writing the runtime Env Files there, so `target`, `args` and `${VARIABLES}` from `.env` work as they do locally. The run servers get a copy in which the app, and any service with the same `image:` (a worker), runs the built image with `pull_policy: never`. Compose services that build images of their own are left out. Run servers don't have the repo, so bind-mount only paths that exist there. The tab shows the file that is running now, and a rollback runs the file that came with that image. Symlinks, files outside the repo and files over 64 KB are refused.
   - **Written here.** The starting file runs the image as `app` on `127.0.0.1:<host port>`, built from the Dockerfile and context in Settings. The built image is passed as `${DEVPULSE_IMAGE}`. You can add Redis, workers and so on; `build:` is not allowed.

   Apps created before this choice existed keep using the file written here.
4. **Env Files tab.** Each file is stored encrypted and can be used at runtime (the compose `env_file`), written into the build context at a path such as `apps/web/.env.production` (for Next.js `NEXT_PUBLIC_*`), or both. Values are masked in logs. **Show values** displays a file after you type your password, every time (it needs Manage on Deploy, wrong passwords are limited to 5 per 15 minutes, and who looked at which file is logged, never the values); closing the dialog clears them from the page.
5. **Deploy.** Follow the live log. A Deployment passes through clone → build → transfer → deploy → cleanup. It succeeds when every container is running (and healthy, if it has a healthcheck) within the health timeout. The newest `keepImages` images stay on each server for **Rollback**.

### Git push webhook

Turn it on in the Project's **Webhook** tab. The secret is shown once.

- **GitHub:** Payload URL `https://<dev-pulse>/api/v1/deploy-hooks/<id>`, content type `application/json`, the secret, and "Just the push event".
- **GitLab:** the same URL, the secret as the **Secret token**, and the "Push events" trigger.

A push to the App's branch queues a Deployment of that exact commit. If a Deployment of the Project is already waiting, the push updates it instead of adding another. Pushes to other branches, tags and branch deletions are skipped (`202 {"status":"skipped","reason":…}`). Optional **watch paths** (`apps/api/**`, `libs/**`, `!**/*.md`) deploy only when the push changed a matching file, which is useful for monorepos. A bad signature gets `401`.

### Nginx and certbot

**Nginx → Scan** reads `/etc/nginx/sites-available`, `sites-enabled` and `conf.d` and runs `certbot certificates`. It changes nothing. Sites are listed by server with their domains, upstream, enabled state and certificate expiry, and linked to the Project whose App serves their domains.

- **New site:** pick the server and a template (reverse proxy with WebSocket headers, static site, redirect or blank), preview it, edit it if you like, then save.
- **Saving any change:**
  - The file is first checked against its last scan. If it changed on the server since, the save is refused.
  - The file is backed up to `/var/backups/devpulse-nginx`.
  - `nginx -t` runs. If it fails, the change is undone and the error is shown. If it passes, nginx reloads.
- **Enable or disable:** sites-available files are linked from or unlinked from sites-enabled; conf.d files are renamed to and from `*.conf.disabled`.
- **Certificates:** **Get certificate** runs `certbot --nginx` for the site's domains (with an optional HTTP→HTTPS redirect). Renew, test renewal (`--dry-run`) and delete are on the Nginx page. certbot runs in the background with live output. Only one nginx or certbot change runs per server at a time.

### DNS (Cloudflare)

**DNS → Add a Cloudflare token.** In Cloudflare, create an API token from the **Edit zone DNS** template, with **Zone → DNS → Edit** and **Zone → Zone → Read** on the zones Dev Pulse may change. Don't use the Global API Key. Dev Pulse lists the token's zones before saving it, so a token that doesn't work is never stored. It is then encrypted and never shown again. You can add several tokens (for several accounts).

- **Zones** are listed under each token with their status (Active, Pending nameservers, Paused). Zones and records are read from Cloudflare; Dev Pulse stores none of them in the database.
- **Records:** a zone's page lists every record with its name relative to the zone (`@` is the zone itself), content, proxy status and TTL, filterable by type and text. A, AAAA, CNAME, TXT, MX and NS records can be added and edited here; other types (SRV, CAA…) are listed and can be deleted, but are edited in Cloudflare.
- **Checks before sending:** names, IP addresses, hostnames, TTL (Auto or 60–86400 s), MX priority and comments are checked first, so Cloudflare only gets valid records. Its own errors (for example a duplicate record) are shown as it words them. Proxied records always get an automatic TTL, and only A, AAAA and CNAME can be proxied.
- **Pointing a domain at a server:** the content field suggests your Servers' IP addresses. For certbot's HTTP check, the domain must already resolve to the server.
- Each add, change and delete is logged with the record's type and name and the admin's name, never its content.
- **App domains:** a Project's App tab checks each of its domains against the addresses of its run Servers (host names are looked up first) and says whether it points there, to only some of them, somewhere else, nowhere, or through a CNAME. Where Dev Pulse can fix it in one step, a button does: a missing record is added as an A or AAAA record per Server (DNS only, automatic TTL, comment `Dev Pulse: <project>`), and a single record pointing elsewhere is changed after you confirm, keeping its TTL, proxy status and comment. Dev Pulse checks the records again just before changing anything, and refuses if they changed since the page loaded. Proxied records show Cloudflare's addresses to the outside world, so the check reads the record itself, not public DNS. To save calls, the list of zones behind each token is kept in memory for 5 minutes; records are always read fresh.

### What is stored

SSH private keys, deploy keys, env files, webhook secrets and Cloudflare API tokens are encrypted with `ENCRYPTION_KEY`. None is shown again, except env files, which **Show values** displays after your password. Deployment logs are kept, masked, for the last `DEPLOYMENTS_KEEP_PER_SERVICE` Deployments of each Project. See [ADR 0006](docs/adr/0006-deployments-over-ssh-with-one-global-queue.md).

## Users and permissions

Everyone signs in with their email, their password, and a code from an authenticator app. An Owner (or anyone with **Manage** on Users & Settings) invites people from **Users → Invite**:

- **Role and access:** each User has an Access Level for each Area: **None** hides it, **View** allows reading, **Manage** allows changes too. A Role fills in the levels, which you can then change (the Role becomes Custom).

  | Area | Pages | Owner | Admin | Deployer | Viewer |
  | --- | --- | --- | --- | --- | --- |
  | Notify | Projects, Notification Types, Integrations, Routing, Messages | Manage | Manage | View | View |
  | Deploy | Project App tabs, Deployments | Manage | Manage | Manage | View |
  | Servers & Terminal | Servers, SSH keys, Terminal | Manage | Manage | View | View |
  | Nginx & DNS | Nginx, certificates, DNS | Manage | Manage | View | View |
  | Users & Settings | Users, Settings | Manage | View | None | None |

  The Terminal needs **Manage** on Servers. Fixing an App's DNS from its App tab needs **Manage** on Nginx & DNS. The Dashboard, Queue and your own Account are open to everyone signed in.
- **Rules:** nobody can give more access than they have, only Owners can make or change Owners, nobody can remove themselves or change their own access, and there is always at least one Owner.
- **Invitations:** with account email set up, Dev Pulse emails a link; otherwise it shows the link once for you to send. The link works once, for 7 days; **New invite link** replaces it. The person picks their name and password (at least 12 characters, not a common password, not containing their email name).
- **Authenticator (required):** after the password, Dev Pulse asks for the 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). Anyone without one, including a newly invited User and accounts from before this, scans a QR code and confirms a code before the sign-in completes. Each code works once. Setup shows 10 recovery codes, each good for one sign-in without the phone. **Account → Authenticator** makes new recovery codes or moves to a new phone (both need the password and a current code). An Owner can **Reset authenticator** on Users for someone who lost both; they are signed out and set it up again at their next sign-in. Sessions from before the authenticator was required are signed out once.
- **Forgotten passwords:** **Forgot password?** on the sign-in page emails a link that works once, for 60 minutes, and always gives the same answer so it doesn't reveal who has an account (at most 3 emails an hour per address). Setting the new password signs out every session and sends a notice. Without account email, an Owner uses **Reset link** on Users and passes it on.
- **Account email:** in **Settings → Account email**, pick one of your Email (SMTP) Integrations and set `APP_URL`. These emails go straight out and are not in the Messages log; links and addresses are never logged.
- **Upgrading:** accounts from before Users become Owners. If `ADMIN_BOOTSTRAP_EMAIL` is set, the account named `ADMIN_BOOTSTRAP_USERNAME` gets it; any other account signs in once with its old username and is asked to add an email first.
- **Stored:** link tokens only as sha256 hashes (invitations on the User, reset links in Redis), passwords only as argon2id hashes, authenticator secrets encrypted with `ENCRYPTION_KEY`, recovery codes only as sha256 hashes.

## NestJS client example

[`examples/nestjs-client/devrelay.client.ts`](examples/nestjs-client/devrelay.client.ts) is a dependency-free client you can copy into any NestJS service. `test/client-example.e2e-spec.ts` runs it against a live DevRelay.

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { DevRelayModule } from './devrelay.client';

@Module({
  imports: [
    DevRelayModule.forRoot({
      baseUrl: process.env.DEVRELAY_URL!, // https://devrelay.internal
      apiKey: process.env.DEVRELAY_API_KEY!, // dr_live_<keyId>.<secret>
    }),
  ],
})
export class AppModule {}
```

```ts
// payments.service.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { DevRelayClient } from './devrelay.client';

@Injectable()
export class PaymentsService implements OnModuleInit {
  constructor(private readonly devrelay: DevRelayClient) {}

  async onModuleInit() {
    // Idempotent: an existing key is fine. An admin then routes it to channels.
    await this.devrelay.registerType('payment.failed', 'Payment failed');
  }

  async handleFailedCharge(orderId: number, reason: string) {
    // Never throws: returns the 202 body, or null if DevRelay rejected/was unreachable.
    await this.devrelay.notify({
      type: 'payment.failed',
      title: `Charge failed for order ${orderId}`,
      message: reason,
      priority: 'high',
      metadata: { orderId, retryable: false },
    });
  }
}
```

Email and SMS go through the same client. They never throw either; check `ok`:

```ts
const result = await this.devrelay.sendEmail({
  integration: 'school-a-smtp', // omit to use the Project's default
  to: [parent.email],
  subject: 'Report card',
  text: 'The report card is attached.',
  attachments: [{ filename: 'report.pdf', contentType: 'application/pdf', content: pdfBuffer }],
});
if (!result.ok) this.logger.warn(`Email not queued: ${result.error}`);

await this.devrelay.sendSms({ to: ['+8801711000000'], message: `Your OTP is ${otp}` });
const status = await this.devrelay.getMessage(result.ok ? result.messageId : ''); // queued | sending | sent | failed
```

## Routing and the in-flight consistency boundary

A **Route** is one `(Project, Notification Type, Integration)` triple with its own `enabled` flag, unique per triple. A Route can only point at an Integration assigned to that Project. A Notification is delivered to an Integration only if all three are enabled (the Type, the Route, and the Integration) and the Integration still belongs to the Project.

- **Fan-out is frozen at accept time.** When `POST /api/v1/notifications` returns `202 queued: N`, the N target Integrations are fixed. Toggling Routes afterwards affects only later Notifications.
- **The Integration is re-checked at send time.** Before every attempt (including retries), the worker re-reads only the target Integration. If it has been deleted, disabled, or unassigned from the Project, the Delivery is dropped cleanly without a retry. If its webhook URL was changed, the latest credentials are used.
- **Cache consistency.** Every admin mutation writes MongoDB first, then synchronously deletes the affected Redis keys (`routes:<projectId>:<typeId>`, `integration:<id>`, `types:<projectId>`, `project:<id>`, `project-by-key-id:<keyId>`). Hard deletes cascade (Project → Types → Routes; Type → Routes; Integration → Routes) and clear every affected key.

## Queue, retries and immediate pruning

Queue `devrelay-notifications`, job `deliver-notification`, one job per Delivery. Each runs in the in-process worker (`QUEUE_CONCURRENCY` per replica).

| Outcome | Behaviour |
| --- | --- |
| `2xx` | Delivered; the job is removed. |
| `5xx`, network error, timeout (`PROVIDER_TIMEOUT_MS`) | Retried with exponential backoff (2 s, 4 s), 3 attempts in total. |
| `429` | Retried after the provider's `Retry-After` (capped at 60 s) instead of the exponential delay. This counts as an attempt. |
| Other `4xx` (`400`/`401`/`403`/`404`…), redirects | `UnrecoverableError`: the job fails immediately with no retry. |

- **Priority:** `critical` → 1, `high` → 2, `normal` → 3, `low` → 4; lower numbers are processed first.
- **Isolation:** each Integration has its own job, so one broken webhook never delays the others.
- **Pruning (ADR 0001):** every job uses `removeOnComplete: true` and `removeOnFail: true`, so a finished, exhausted or unrecoverable job is deleted from Redis immediately. That is why **Queue Status** normally shows `Completed` and `Failed` at `0`.
- **Shutdown:** on `SIGTERM`, the worker stops taking new jobs and waits for active Deliveries to finish.

## Security

- **Admin auth:** Users sign in with email and password (ADR 0008). Passwords are stored only as argon2id hashes, which can't be turned back into the password; older hashes are upgraded at the next sign-in. A wrong email and a wrong password get the same answer and take as long. Sessions are stored in Redis behind HTTP-only `SameSite=Lax` cookies (`Secure` in production), with a new session id at sign-in. Every User also needs an authenticator app code (TOTP, RFC 6238); a code is accepted once and only within 30 seconds either side, and five wrong codes end the attempt. Sign-in is rate-limited per IP and per email, and every mutating form has a CSRF token. Every admin request re-reads the User, so removal, access changes and password resets take effect on the next click.
- **API keys (ADR 0003, ADR 0007):** `dr_live_<keyId>.<secret>`. Requests are checked against `keyId` and an HMAC-SHA256 (peppered) digest of the secret, in constant time. The full key is also stored encrypted with `ENCRYPTION_KEY`, so an admin can show or copy it again from the Project page; it is fetched only when asked for (CSRF-protected, `no-store`) and is never in the page HTML. Keys made before this was added must be rotated once to become copyable. Rotation and revocation take effect immediately in MongoDB and Redis. Project keys can never access `/*`.
- **Network:** optional per-Project IPv4/IPv6 and CIDR allowlists, evaluated against `req.ip` under an explicit `TRUST_PROXY`.
- **Webhooks:** encrypted at rest, never rendered, protected by the SSRF allowlist above, and called with no redirects.
- **Browser:** Helmet with a strict CSP (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`), and no inline scripts, handlers or style attributes. CSS, JavaScript and fonts are all served locally, so the UI works air-gapped.
- **Email and SMS:** SMTP passwords and gateway secrets are encrypted like webhooks and never shown again. Hosts are checked against private ranges on save and at send time. HTML bodies are only ever shown as escaped source in the admin UI.
- **Cloudflare tokens:** encrypted like webhooks, never shown again, only sent to Cloudflare in the `Authorization` header. Zone and record ids are checked before they go into a request path.
- **Deployments (ADR 0006):** anyone with the admin login can run commands on your Servers, so guard it like root access. SSH host keys are pinned after you confirm them, and a mismatch is always refused. Remote commands are built from quoted argument lists. Secrets (keys, env files, file contents) go over stdin, never on a command line, and env values are masked in deploy logs.
- **Terminal:** the WebSocket (`/terminal/ws`) is accepted only from this site's own pages (Origin check), with a one-time ticket that expires in a minute and that the page gets with its CSRF token, and only while the admin session is signed in. Keystrokes and output are never stored or logged; the log records who opened a terminal on which Server and for how long. Only the terminal page allows inline styles (xterm.js needs them); scripts stay `'self'` everywhere.
- **Logging:** DevRelay never logs webhook URLs, raw API keys, passwords, Notification content, or email and SMS addresses or bodies. Delivery logs carry only the job id, Integration id, attempt and a sanitized reason.

## Testing

```bash
pnpm test        # unit: crypto, API keys, CIDR, SSRF, Discord/Slack formatting, backoff, validation
pnpm test:e2e    # real-backend E2E against MongoDB + Redis from .env
```

The E2E suites need local MongoDB and Redis, and a `.env` with `NODE_ENV=test`, `ALLOW_CUSTOM_WEBHOOK_HOSTS=true`, a test database, and `devrelay_test:` Redis prefixes. They boot the whole app and use a local HTTP server in place of Discord/Slack, covering real outbound delivery, retries, `429`, permanent failures and timeouts. Redis outages are simulated through a narrow fault-injection seam in `RedisService`.

To run everything in Docker against throwaway backends instead:

```bash
docker compose --profile test run --rm --build e2e
```

Notable suites: `no-storage.e2e-spec.ts` is the mandatory ADR 0001 audit. It checks that only the expected collections exist, that no Notification text appears in MongoDB (including the `messages` log), and that no job data remains in Redis after success, retry exhaustion and unrecoverable failures. `security.e2e-spec.ts` covers CSP, secret exposure and log contents. `messages.e2e-spec.ts` sends real email to an in-process SMTP server (`smtp-server`) and SMS to a local gateway. `servers`, `deployments`, `nginx` and `terminal` e2e suites run against in-process SSH servers (`ssh2`) that record every command and its stdin. `nginx-scripts.spec.ts` runs the real nginx scripts against a temporary directory with a stand-in `nginx`. `dns.e2e-spec.ts` runs against an in-process stand-in for the Cloudflare API that records every request. `users.e2e-spec.ts` covers invitations, access per Area, authenticator setup and reset, and password reset with a local SMTP server. The suites sign in as their own Owners (`e2e-owner@example.test`, plus `e2e-owner-<n>@example.test` per extra Jest worker, each with a fixed test authenticator secret), so they never touch your account.

## Architecture decisions

- [ADR 0001 — No Notification storage and immediate job pruning](docs/adr/0001-no-notification-storage-and-immediate-job-pruning.md)
- [ADR 0002 — Redis for runtime state, MongoDB for configuration](docs/adr/0002-redis-for-runtime-state-and-mongodb-for-config.md)
- [ADR 0003 — Structured API keys with HMAC-SHA256](docs/adr/0003-structured-api-keys-with-hmac-sha256.md)
- [ADR 0004 — Auto-register Notification Types on first Notification](docs/adr/0004-auto-register-notification-types.md)
- [ADR 0005 — A 30-day Message log for email and SMS](docs/adr/0005-message-log-for-email-and-sms.md)
- [ADR 0006 — Deploy over SSH with stored keys, keep deployment logs, one deployment at a time](docs/adr/0006-deployments-over-ssh-with-one-global-queue.md)
- [ADR 0007 — Keep API keys encrypted so admins can copy them again](docs/adr/0007-keep-api-keys-encrypted-so-admins-can-copy-them-again.md)
- [ADR 0008 — Users with per-Area access; sign in by email](docs/adr/0008-users-with-per-area-access-and-email-sign-in.md)
- [ADR 0009 — Require an authenticator; show env files after the password](docs/adr/0009-require-an-authenticator-and-show-env-files-after-the-password.md)
- [Glossary](GLOSSARY.md)
