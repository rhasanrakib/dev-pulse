# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Internal engineers and ops people who set up and run the notification hub for their team (confirmed). They work at a desk, in short focused sessions. They register Projects and issue API keys, wire up Discord and Slack Integrations, turn Routes on and off in the routing matrix, mute noisy Notification Types, and check queue health. They are technical, they know the domain vocabulary, and they read status at a glance.

## Product Purpose

A self-hosted notification hub. Services send Notifications to one REST API using a per-Project API key, and the hub routes each one asynchronously, with retries, to the Discord and Slack Integrations an admin has chosen. Success means:

- webhook URLs live in one encrypted vault instead of every repo's env;
- an alert category can be muted or re-routed from the admin with no deploy;
- callers get a `202` in milliseconds while provider outages are absorbed by the queue.

## Positioning

**It never stores Notification content.** MongoDB holds configuration only, and finished Delivery jobs are removed from Redis immediately. There is no message history, analytics or inbox, by design. Routing is an explicit matrix of independent `(Project, Notification Type, Integration)` toggles.

## Operating Context

- **Admin UI:** server-rendered (NestJS + EJS, Bootstrap 5 JS for modals), behind session login with CSRF on every form.
- **Pages:** Dashboard (live counts and queue summary), Projects (CRUD, API key rotate/revoke, Notification Types grouped by key prefix, curl examples), Integrations (Discord/Slack, encrypted webhook, per-Provider bot identity, synchronous "Test integration"), Routing Matrix, Queue, Settings (runtime config, flush config cache).
- **Security:** the Content-Security-Policy forbids inline scripts, so all JS is served from `/public/js`.

## Capabilities and Constraints

- **Vocabulary:** Project, Notification Type, Notification Type Group, Provider, Integration, Route, Notification, Delivery (see GLOSSARY.md). UI copy must use these terms.
- **Raw API keys** (`dr_live_<keyId>.<secret>`) are shown exactly once (on create or rotate). Afterwards only the key ID is displayable.
- **Partial failures:** a Redis cache-invalidation failure surfaces as a warning flash ("Flush config cache in Settings"), never a silent success.
- **Destructive actions:** hard deletes, key rotation and revocation go through confirmation modals.
- **No content to show:** there is no Notification history, so empty and summary states must not imply one.

## Brand Commitments

- **Name:** the product is shown as **Dev Pulse** in the UI (renamed from "DevRelay").
- **Not renamed:** internal identifiers stay as they are. That covers Redis prefixes (`devrelay:*`), the queue name (`devrelay-notifications`), the API key prefix (`dr_live_`) and env vars, because changing them would break running deployments.
- **No other assets:** there is no logo, palette or typeface to honour.
- **Look (chosen 2026-12-17):** the category standard, a clean, modern admin, executed at full craft and without irony. The quality bar is the Vercel dashboard, Linear, the Stripe Dashboard and GitHub settings.

## Evidence on Hand

- **Real data:** the admin pages only (Projects, Integrations, Routes, queue counts) from the user's own instance.
- **Not available:** screenshots, testimonials or metrics. Do not fabricate them.

## Product Principles

1. **Configuration is the product.** Show exactly what is wired and what is muted; never imply stored message content.
2. **Safety over speed for destructive changes.** Key rotation, deletes and Route changes must be explicit and confirmable.
3. **Status at a glance.** Enabled, disabled and failing states must be distinguishable without reading.
4. **Same words everywhere.** The UI, API and docs share one domain vocabulary.

## Accessibility & Inclusion

- No specific standard has been set.
- **Baseline:** keyboard-operable forms and modals, visible focus, and status that never relies on colour alone.
