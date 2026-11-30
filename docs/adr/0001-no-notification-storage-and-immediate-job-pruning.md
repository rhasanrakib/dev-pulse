# No Notification Storage and Immediate Job Pruning

DevRelay must route developer **Notifications** without becoming a data store for potentially sensitive application payloads. We decided never to persist **Notifications** or **Delivery** history in MongoDB and to configure BullMQ with immediate job removal (`removeOnComplete: true` and `removeOnFail: true`).

## Considered Options

- **Persist delivery logs in MongoDB** — would enable audit trails and replay, but introduces payload retention liability, unbounded collection growth, and contradicts DevRelay's stateless-relay mandate.
- **Retain a rolling window of completed/failed jobs in Redis** — would populate counters on `/admin/queue`, but leaves sensitive notification payloads sitting in Redis after processing completes.

## Consequences

- `/admin/queue` will show `0` for `Completed` and `Failed` counts under normal operation because only in-flight (`Waiting`, `Active`, `Delayed`) **Deliveries** exist in Redis; the UI must explain this explicitly so operators do not treat it as a bug.
- Testing an **Integration** from the admin dashboard runs synchronously rather than through the queue so admins receive immediate pass/fail feedback without delivery logs.
