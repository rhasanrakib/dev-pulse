# DevRelay

Centralized developer notification hub that routes notifications from registered software projects to external messaging integrations without persisting notification content or delivery history.

## Language

**Project**:
A registered software application or service that sends **Notifications** to DevRelay using dedicated credentials.
_Avoid_: App, client, service, tenant

**Notification Type**:
A named category of **Notification** scoped to a single **Project**, used to classify events and control routing independently.
_Avoid_: Event type, alert type, category, topic

**Notification Type Group**:
The prefix of a **Notification Type** key before its first `.` (`deploy` for `deploy.success`), or `other` when the key has no dot. Display-only: it never affects routing.
_Avoid_: Category, namespace, folder

**Provider**:
A supported external messaging platform (such as Discord or Slack) that defines how **Deliveries** are formatted and transmitted.
_Avoid_: Platform, vendor, integration type

**Integration**:
A single configured target endpoint belonging to a **Provider**, assigned to one or more **Projects**. Only those **Projects** can route to it.
_Avoid_: Channel, destination, webhook, target

**Route**:
An explicit toggle linking a **Project**'s **Notification Type** to an **Integration** to enable or disable **Delivery** along that path.
_Avoid_: Rule, subscription, binding, mapping

**Notification**:
A single inbound alert or message submitted by a **Project** under one of its **Notification Types**.
_Avoid_: Event, alert, payload, message

**Delivery**:
A single independent attempt sequence to send one **Notification** to one target **Integration** selected by an enabled **Route**.
_Avoid_: Dispatch, job, send, fan-out
