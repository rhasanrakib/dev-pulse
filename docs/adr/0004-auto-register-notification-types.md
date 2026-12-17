# Auto-register Notification Types on first Notification

**Projects** had to register every **Notification Type** before sending, and an unknown `type` key returned `404`. Integrating developers want to add new event kinds by simply sending them. We decided that `POST /api/v1/notifications` auto-registers an unknown key. The new type is enabled, named from its key, flagged `autoRegistered`, and created with **zero Routes**, so a new key is accepted (`202`, `queued: 0`, `typeRegistered: true`) but never delivered until an admin enables a **Route**. The admin UI groups a Project's types by the key prefix before the first `.` (the **Notification Type Group**), so dynamically created types stay readable.

## Considered Options

- **Keep explicit registration (`404` on unknown keys)**: catches typos at the client, but every new event kind needs a deploy-time registration step.
- **Bulk sync endpoint** (client upserts its type list at startup): explicit, but still a separate step that can drift from what the client actually sends.
- **Inherit Routes from the same group**: new `deploy.*` types would deliver immediately, but registering a type would then silently enable delivery, which the routing model forbids.

## Consequences

- A typo'd key creates a type instead of failing. It delivers nothing (zero Routes) and is visible in the admin UI marked `auto`.
- `MAX_NOTIFICATION_TYPES_PER_PROJECT` (default 100) caps unbounded creation, for example from keys that embed IDs. A new key past the cap returns `422`. Concurrent first sends of different keys can overshoot the cap slightly.
- Deleting a type no longer silences it: the next Notification recreates it. **Disabling** is the way to mute a type.
- Auto-registration on a cache miss reads and writes MongoDB on the request path. This happens only once per new key; afterwards the type is served from the Redis config cache as before.
