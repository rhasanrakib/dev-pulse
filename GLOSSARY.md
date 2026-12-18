# DevRelay

Centralized developer notification hub that routes notifications from registered software projects to external messaging integrations without persisting notification content or delivery history. It also sends email and SMS for those projects, which it keeps in a short-lived **Message** log, and builds and deploys their apps to the organisation's servers.

## Language

**Project**:
A software application registered in Dev Pulse. It sends **Notifications** with its own API key, and can have one **App** that Dev Pulse deploys. A monorepo with several apps is one Project per app. A Project can carry one **Project Tag**.
_Avoid_: Client, service, tenant

**Project Tag**:
A label that groups **Projects** in the tag view of the Projects page. A Project has at most one; typing a new name creates it. Names match without regard to case.
_Avoid_: Label, category, group

**Notification Type**:
A named category of **Notification** scoped to a single **Project**, used to classify events and control routing independently.
_Avoid_: Event type, alert type, category, topic

**Notification Type Group**:
The prefix of a **Notification Type** key before its first `.` (`deploy` for `deploy.success`), or `other` when the key has no dot. Display-only: it never affects routing.
_Avoid_: Category, namespace, folder

**Provider**:
A supported way of sending: Discord or Slack webhooks for **Notifications**, SMTP for email, or an HTTP SMS gateway for SMS. It defines how a send is formatted and transmitted.
_Avoid_: Platform, vendor, integration type

**Channel**:
What a **Provider** sends: `chat` (Discord, Slack), `email` (SMTP) or `sms` (HTTP gateway). Derived from the Provider, never chosen separately. Only chat Integrations take part in routing.
_Avoid_: Medium, transport, type

**Integration**:
A single configured target endpoint or sending account belonging to a **Provider**, assigned to one or more **Projects**. Only those **Projects** can route to it or send through it.
_Avoid_: Destination, webhook, target, account

**Integration Key**:
The unique kebab-case name of an email or SMS **Integration**, such as `school-a-smtp`. A send request names the Integration by this key.
_Avoid_: Integration name, slug, id

**Default Integration**:
The email or SMS **Integration** a **Project** sends through when a request names no **Integration Key**. One per Channel, chosen from the Project's assigned Integrations.
_Avoid_: Primary, fallback

**Route**:
An explicit toggle linking a **Project**'s **Notification Type** to an **Integration** to enable or disable **Delivery** along that path.
_Avoid_: Rule, subscription, binding, mapping

**Notification**:
A single inbound alert or message submitted by a **Project** under one of its **Notification Types**.
_Avoid_: Event, alert, payload, message

**Delivery**:
A single independent attempt sequence to send one **Notification** to one target **Integration** selected by an enabled **Route**.
_Avoid_: Dispatch, job, send, fan-out

**Message**:
One email, or one SMS to one phone number, sent by a **Project** through an email or SMS **Integration** to recipients the caller names. Unlike a **Notification**, a Message is logged (without attachment files) for a limited time.
_Avoid_: Mail, text, notification

### Deployments

**SSH Key**:
An ed25519 key pair held by Dev Pulse, generated in the panel or imported, with the private half encrypted. It is used either to log in to **Servers** or as a git deploy key.
_Avoid_: Credential, certificate, secret

**Server**:
A machine Dev Pulse reaches over SSH with an **SSH Key** and a pinned host key. Its roles are `build` (clones and builds images), `run` (runs **Apps** with Docker Compose), or both.
_Avoid_: Host, node, machine, droplet

**App**:
The deployable part of a **Project**, set up from the Project page. It has a main repo and branch, optional extra repos, a compose file (read from the repo on each build, or written in Dev Pulse), **Env Files**, one build **Server** and one or more run **Servers**. A Project has at most one. Formerly called a Service (see ADR 0010).
_Avoid_: Service, application, container, deployment

**Env File**:
Named, encrypted `.env` content belonging to an **App**. It can be used at runtime (the compose `env_file`), written into the build context at a set path at build time, or both.
_Avoid_: Secret, config, variables

**Deployment**:
One run of the pipeline for one **App** and one commit: queued, then building, transferring and deploying, ending succeeded, failed or cancelled. Only one Deployment runs at a time across Dev Pulse. Redeploy, Rollback and Stop are Deployments too.
_Avoid_: Release, build, job, rollout

**Nginx Site**:
One file in a **Server**'s `/etc/nginx/sites-available`, `sites-enabled` or `conf.d`, as the last scan read it. An Nginx Site is enabled when nginx loads it.
_Avoid_: Vhost, config, server block

**Certificate**:
A certbot certificate on a **Server**: its name, its domains and its expiry date.
_Avoid_: SSL, cert, TLS key

**Cloudflare Token**:
A Cloudflare API token Dev Pulse uses to list zones and change their **DNS Records**. Stored encrypted; never shown again.
_Avoid_: API key, Cloudflare account, credentials

**DNS Record**:
One record in a Cloudflare zone (A, AAAA, CNAME, TXT, MX, NS…), read from and saved to Cloudflare directly. Its name is written relative to the zone, with `@` for the zone itself.
_Avoid_: Domain, DNS entry

### Users

**User**:
A person who signs in to the admin panel with their email and password. Has a **Role** and an **Access Level** per **Area**.
_Avoid_: Admin (for any signed-in person), account, member

**Area**:
One of five parts of the panel that access is given for: Notify, Deploy, Servers & Terminal, Nginx & DNS, Users & Settings.
_Avoid_: Section, module, scope

**Access Level**:
What a **User** may do in an **Area**: None (hidden), View (read) or Manage (read and change).
_Avoid_: Permission, right

**Role**:
A preset of **Access Levels**: Owner, Admin, Deployer or Viewer; Custom once a level is changed. Owners can also manage other Owners.
_Avoid_: Group, profile

**Invitation**:
A one-time link, sent by email or passed on by hand, with which a new **User** chooses a password. Expires after 7 days.
_Avoid_: Signup, registration

**Authenticator**:
An app on a **User**'s phone that shows a new 6-digit code every 30 seconds. Every User must enter one when signing in.
_Avoid_: 2FA token, OTP device, MFA

**Recovery Code**:
One of ten one-time codes shown when an **Authenticator** is set up, used to sign in without the phone.
_Avoid_: Backup code, reset code
