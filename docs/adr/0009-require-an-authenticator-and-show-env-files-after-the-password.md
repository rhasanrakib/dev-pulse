# Require an Authenticator; Show Env Files After the Password

A Dev Pulse login can run commands on every Server and read every secret, so a stolen password was enough to take over production. We decided that **every User must use an authenticator app** (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds) on every sign-in, with no way to turn it off. We also decided that **Env File values can be shown again**, but only after the admin types their password, every time.

## Authenticator

- Sign-in is two steps. A right password only starts a 10-minute pending sign-in in the session. The code finishes it with a new session id. The pending step also fails if the User was signed out everywhere in between, for example by a password reset.
- Users without an authenticator (new invitations, accounts from before this, after an Owner's reset) scan a QR code before the sign-in completes. The secret stays encrypted in the session until a code confirms it.
- Secrets are stored encrypted with `ENCRYPTION_KEY`. A code is accepted for the current 30-second step and one either side. The accepted step is recorded atomically, so no code works twice. Five wrong codes end the attempt, and wrong codes count toward the per-account sign-in limit.
- Ten recovery codes (about 50 bits each) are shown once at setup and stored as sha256 hashes. Each works once in place of an app code. New ones, or moving to a new phone, need the password and a current code.
- An Owner can reset someone's authenticator (for a lost phone and lost codes). It signs them out, and they set it up again at the next sign-in. Nobody resets their own from Users.
- The guard signs out any session whose User has no authenticator, so sessions from before this change end once.
- The QR code is an SVG drawn on the server (`qrcode` package), so the CSP stays `img-src 'self' data:` with no script.

## Showing Env Files

- `POST /admin/services/:id/env-files/:fileId/reveal` needs Manage on Deploy, the CSRF token and the password. It answers JSON with `no-store`. The page fetches it on demand and clears it when the dialog closes.
- Wrong passwords are limited to 5 per 15 minutes per User. The log records which User saw which file of which Service, never the values.
- The password is asked for every time, not once per session, so an unattended signed-in browser does not expose them.

## Considered Options

- **Authenticator optional, or required by an Owner switch**: weaker by default, and one forgotten switch leaves root access behind a password.
- **WebAuthn / passkeys**: stronger against phishing, but needs a browser API, HTTPS everywhere and more UI; TOTP works with apps people already have.
- **Keep env files write-only**: the safest, but admins kept separate copies to know what was deployed, which is worse.

## Consequences

- Losing the phone and the recovery codes means asking an Owner. If the only Owner loses both, recovery needs database access: clear `totp` on that `admin_users` document.
- Changing `ENCRYPTION_KEY` makes stored authenticator secrets unreadable; everyone would need an Owner reset, or the database fix above.
- Tests sign in with fixed per-account test secrets (`test/support/test-app.ts`); there is no switch to skip the authenticator.
