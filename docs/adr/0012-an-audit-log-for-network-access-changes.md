# An Audit Log for Network Access Changes

The private network (ADR 0011) changes who can reach our Servers: devices added and revoked, ports closed, SSH limited. Those changes need a record of who made them, when, and whether they worked. We decided to keep an **audit log** in MongoDB, `audit_events`, written by the server code that makes the change.

## Decisions

- One document per change: `at`, `actor` (the User's name or email at the time) and `actorId`, `area`, `action` (e.g. `private-network.hub.enable`), `target` and `targetId`, a one-line `detail`, and `outcome` (`ok` or `failed`). Failed attempts are recorded too.
- Never a secret: `detail` is plain text of at most 500 characters, and anything shaped like a WireGuard key is hidden before it is stored.
- Recording never blocks or fails the change it records; a failed write is logged as a warning.
- For now only the private network writes to it. It is shown on the Private network page.

## Considered Options

- **Operation logs only** (Redis, one day): enough to debug a run, not to answer "who revoked this device last month".
- **Application logs**: not searchable from the panel, and not kept long enough.

## Consequences

- `audit_events` grows without limit; a retention rule can be added when it matters.
