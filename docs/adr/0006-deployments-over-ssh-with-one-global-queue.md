# Deploy over SSH with stored keys, keep deployment logs, and run one deployment at a time

Dev Pulse now builds and deploys **Services** (apps inside a **Project**) to **Servers**, and manages nginx and certbot on them. It reaches each Server over SSH using an **SSH Key** that Dev Pulse holds. The server needs no agent, only Docker, the Compose plugin and, if wanted, nginx and certbot. Images are built from the repo's own Dockerfile on a build Server. They are streamed (`docker save | gzip` → Dev Pulse → `docker load`) to each run Server with no registry, and started with Docker Compose (stop and replace).

We made three decisions that change what Dev Pulse is trusted with and what it stores.

**1. Dev Pulse holds keys that control production servers.**
- **Private halves:** the private halves of SSH Keys (both login keys and git deploy keys) are stored in `ssh_keys`, encrypted with `ENCRYPTION_KEY` (AES-256-GCM, as for Integration secrets). Dev Pulse never shows them again and never logs them.
- **Host keys:** each Server's host key is pinned only after the admin compares its fingerprint (trust on first use). Dev Pulse never connects to a Server whose host key is not pinned, and refuses any mismatch.
- **Commands:**
  - Every remote command is built from an argv array with single-quoting (`shell-quote.ts`).
  - Values typed by an admin are validated before they reach a command.
  - Secrets (deploy keys, env files, compose and nginx file content) travel on stdin, never in argv.

**2. Deployment logs are stored.**
- **Where:** a Deployment's output is kept on the `deployments` document, masked (env values and webhook secrets replaced with `••••`) and capped at `DEPLOY_LOG_MAX_BYTES` (start and end kept).
- **Retention:** only the last `DEPLOYMENTS_KEEP_PER_SERVICE` per Service are kept.
- **Relation to ADR 0001:** this is a second exception to ADR 0001, after the Message log (ADR 0005). Deploy output is operational evidence, not Notification content.
- **Other stored data:** nginx file snapshots (`nginx_sites`) and certificate lists (`certificates`) are stored as configuration.
- **Redis:** live output goes through a Redis stream that expires after 24 hours. Certbot runs are kept only in Redis, for a day.

**3. One deployment runs at a time, across everything.** The `devrelay-deployments` BullMQ queue uses global concurrency 1, so even several Dev Pulse instances never build or roll out two Services at once. Builds don't compete for the build Server's CPU, and the order of events is easy to read. A webhook push for a Service that already has a waiting deployment updates that deployment instead of adding another. Nginx and certbot changes do not use the queue: they take a per-Server Redis lock instead.

## Considered Options

- **An agent on each server**: it could open the connection outward and needs no inbound SSH. But it is one more thing to install, upgrade and secure on every machine. SSH is already there.
- **A container registry**: faster transfers that can resume, but it is one more service to run and hold credentials for. Streaming the image through Dev Pulse works with nothing extra and is fast enough for app-sized images.
- **Not storing logs (Redis only)**: in line with ADR 0001, but a failed deployment from last night could not be explained this morning.
- **Parallel deployments**: faster when many Services change at once, but builds would compete for one build Server, and two rollouts to the same Server could interleave.

## Consequences

- **Exposure:** anyone with admin access to Dev Pulse can run commands as the Servers' SSH users (root, or a user with passwordless sudo). Protect the admin login and `ENCRYPTION_KEY` like production root credentials.
- **Restarts:** a restart of Dev Pulse during a deployment marks that deployment failed ("Interrupted"). The workspace on the build Server is left in a temporary directory that the OS cleans up.
- **Queueing:** a slow build delays every other deployment behind it. Each step has a time limit (`DEPLOY_STEP_TIMEOUT_MS`), and deployments can be cancelled.
- **Nginx edits:**
  - Every edit checks the file's sha256 against the last scan, backs it up to `/var/backups/devpulse-nginx`, and runs `nginx -t`. If the test fails, the edit is undone.
  - A change made on the server since the last scan is never overwritten.
- **Browser terminal:** admins can open an interactive shell on a Server from the panel, on its own SSH connection. Nothing typed or shown is stored; only who opened it, where, and for how long is logged. The terminal page is the one page whose CSP allows inline styles, which xterm.js needs.
- **No-storage audit:** `no-storage.e2e-spec.ts` now allows `ssh_keys`, `servers`, `services`, `deployments`, `nginx_sites` and `certificates`.
