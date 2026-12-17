# Users With Per-Area Access; Sign In by Email

Dev Pulse had one bootstrapped admin who signed in with a username, so the only way to let someone else in was to share that login, which gives them root on every Server. We decided that **Users** sign in with their **email**, are **invited** by email, and have an **Access Level** (None, View or Manage) for each of five **Areas**: Notify, Deploy, Servers & Terminal, Nginx & DNS, and Users & Settings. A **Role** (Owner, Admin, Deployer, Viewer) is only a preset that fills in the levels; edited levels make it Custom. Reads need View, changes need Manage, and the Terminal needs Manage on Servers even to open.

## How it holds

- `AdminAuthGuard` loads the User on every admin request and compares a `sessionVersion` kept in the session. Removing a User, changing their access, or resetting their password takes effect on their next click, and the Terminal WebSocket checks the same thing while a shell is open.
- Areas are declared on controllers with `@Area(...)`. The server refuses with a 403 page; view-only pages also hide their change controls so nobody tries.
- Nobody can grant more than they have, only Owners touch Owners, nobody changes their own access, and the last Owner can't be removed or demoted.

## Links in emails

- Invitation and reset tokens are 256-bit random values. Only their sha256 hash is stored: invitations on the User (7 days), reset links in Redis (60 minutes, one per User, used up with `GETDEL`).
- Links are built from `APP_URL`, never from the request's `Host` header, which anyone can set to send a victim a link to their own site.
- "Forgot password?" answers the same whether or not the email has an account, and is limited per IP and per address.
- Account email is sent through an Email Integration picked in Settings, straight out rather than through the Messages log (ADR 0005): it belongs to no Project and carries secret links. Without one, the panel shows each link once for an admin to pass on.

## Considered Options

- **Fixed roles only**: simpler, but a "deploys but can't touch DNS" person needs a new role in code.
- **Per-Area levels only**: flexible, but every invite means filling in five levels.
- **Separate SMTP settings for account email**: one more set of secrets to manage, when Email Integrations already have them, encrypted.

## Consequences

- One MongoDB read per admin request. `admin_users` is small and read by `_id`.
- Accounts from before this change become Owners. One whose username is an email, or that matches `ADMIN_BOOTSTRAP_USERNAME` while `ADMIN_BOOTSTRAP_EMAIL` is set, gets that email; others sign in once with the username and must add an email first.
- A new `app_settings` collection holds which Integration sends account email (no secrets).
