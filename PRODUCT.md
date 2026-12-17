# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Internal engineers and ops people who set up and run the notification hub for their team (confirmed). They work at a desk, in short focused sessions. They register Projects and issue API keys, wire up Discord and Slack Integrations and the SMTP and SMS gateway accounts each Project sends through, turn Routes on and off in the routing matrix, mute noisy Notification Types, check queue health, and look up whether an email or SMS went out. They also deploy the organisation's apps: they add Servers over SSH, define Services under Projects, deploy and roll back, follow live build logs, and manage nginx sites and certbot certificates on those Servers. They are technical, they know the domain vocabulary, and they read status at a glance.

## Product Purpose

A self-hosted notification hub. Services send Notifications to one REST API using a per-Project API key, and the hub routes each one asynchronously, with retries, to the Discord and Slack Integrations an admin has chosen. Success means:

- webhook URLs live in one encrypted vault instead of every repo's env;
- an alert category can be muted or re-routed from the admin with no deploy;
- callers get a `202` in milliseconds while provider outages are absorbed by the queue;
- any Project in the organisation sends email (with attachments, to/cc/bcc) and SMS with one API call, through its own SMTP accounts and gateways, picked per request by Integration Key;
- a Project's apps (Nest, Next.js, Nx monorepos, multi-repo) deploy from a button or a git push. Each is built on a build Server with the repo's own compose file (or a Dockerfile), copied to its run Servers, and started with Docker Compose. Deployments go one at a time, with live logs and rollback;
- the nginx sites and certificates on every Server can be read and changed from one page, with every change tested by `nginx -t` before it stays.

## Positioning

**It never stores Notification content.** For Notifications, MongoDB holds configuration only, and finished Delivery jobs are removed from Redis immediately; there is no Notification history, analytics or inbox, by design. **Email and SMS are the exception:** each Message is kept for 30 days (never its attachment files) so "did it go out?" can be answered (ADR 0005). Routing is an explicit matrix of independent `(Project, Notification Type, Integration)` toggles. **Deployment logs** are the second exception: they are kept, masked, for the last 50 Deployments of each Service (ADR 0006).

## Operating Context

- **Admin UI:** server-rendered (NestJS + EJS, one hand-written stylesheet, native `<dialog>` for confirmations, small static scripts because the CSP forbids inline JS), behind session login with CSRF on every form.
- **Pages:** Dashboard (live counts and queue summary), Projects (CRUD, API key rotate/revoke, Notification Types grouped by key prefix, curl examples), Integrations (Discord/Slack with encrypted webhook and per-Provider bot identity; Email (SMTP) and SMS gateway accounts with an Integration Key and encrypted secrets; synchronous test), Routing Matrix (chat Integrations only), Messages (email/SMS log with filters, detail and retry; Compose to send by hand), Queue (both queues), Settings (runtime config, flush config cache). The Project page also sets the default Email and SMS Integrations and lists its Services. Under **Deploy**: Services (tabs for overview, deployments, logs, env files, repos, compose, webhook and settings), Deployments (the global queue and history, with a live log page), Servers (connect, pin the host key, check tools, containers), Nginx (scan, sites grouped by server, new site from a template, edit with `nginx -t`, certbot), DNS (Cloudflare tokens, zones, and adding, editing and deleting DNS records; a Service's Overview shows where each of its domains points and fixes it in one step), and SSH Keys. Under **System**: Users (invite by email with a Role and per-Area access), Settings (including which Email Integration sends account email). Every User has an Account page (name, email, password, sign out other sessions); sign-in is by email, password and an authenticator app code (required for everyone, with recovery codes), with Forgot password. Env Files can be shown after re-entering the password.
- **Security:** the Content-Security-Policy forbids inline scripts, so all JS is served from `/public/js`.

## Capabilities and Constraints

- **Vocabulary:** Project, Notification Type, Notification Type Group, Provider, Channel, Integration, Integration Key, Default Integration, Route, Notification, Delivery, Message, SSH Key, Server, Service, Env File, Deployment, Nginx Site, Certificate, Cloudflare Token, DNS Record, User, Area, Access Level, Role, Invitation, Authenticator, Recovery Code (see GLOSSARY.md). UI copy must use these terms.
- **Raw API keys** (`dr_live_<keyId>.<secret>`) are kept encrypted so a signed-in admin can show or copy them again from the Project page (ADR 0007). They are fetched only on request and never placed in page HTML.
- **Partial failures:** a Redis cache-invalidation failure surfaces as a warning flash ("Flush config cache in Settings"), never a silent success.
- **Destructive actions:** hard deletes, key rotation and revocation go through confirmation modals.
- **No content to show:** there is no Notification history, so empty and summary states must not imply one. Only Messages (email and SMS) have a history.
- **Untrusted HTML:** email HTML bodies are shown only as escaped source, never rendered.
- **Production power:** Dev Pulse runs commands on production Servers. SSH private keys and webhook secrets are never shown again after creation, env file values are never shown back (only their keys), and deploy logs mask env values.

## Brand Commitments

- **Name:** the product is shown as **Dev Pulse** in the UI (renamed from "DevRelay").
- **Not renamed:** internal identifiers stay as they are. That covers Redis prefixes (`devrelay:*`), the queue names (`devrelay-notifications`, `devrelay-messages`, `devrelay-deployments`), the API key prefix (`dr_live_`) and env vars, because changing them would break running deployments.
- **No other assets:** there is no logo, palette or typeface to honour.
- **Look (chosen 2026-12-17):** the category standard, a clean, modern admin, executed at full craft and without irony. The quality bar is the Vercel dashboard, Linear, the Stripe Dashboard and GitHub settings.

## Evidence on Hand

- **Real data:** the admin pages only (Projects, Integrations, Routes, queue counts) from the user's own instance.
- **Not available:** screenshots, testimonials or metrics. Do not fabricate them.

## Product Principles

1. **Configuration is the product.** Show exactly what is wired and what is muted; never imply stored Notification content. The Message log is the one place content is shown.
2. **Safety over speed for destructive changes.** Key rotation, deletes and Route changes must be explicit and confirmable.
3. **Status at a glance.** Enabled, disabled and failing states must be distinguishable without reading.
4. **Same words everywhere.** The UI, API and docs share one domain vocabulary.

## Accessibility & Inclusion

- No specific standard has been set.
- **Baseline:** keyboard-operable forms and modals, visible focus, and status that never relies on colour alone.
