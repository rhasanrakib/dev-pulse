# Keep API Keys Encrypted So Admins Can Copy Them Again

Under ADR 0003 a **Project**'s raw API key was shown once, on create or rotate. Admins lost keys and had to rotate, which broke every client using the old key. We decided to also store each key encrypted (AES-256-GCM with `ENCRYPTION_KEY`, the same as webhook URLs and SMTP passwords) in `projects.apiKeyEncrypted`, so a signed-in admin can show or copy the full key from the **Project** page at any time. This changes only the "shown once" part of ADR 0003. Verification still uses the keyId and the peppered HMAC-SHA256 digest only; the encrypted copy is never read on the API path.

## How it is handed out

- The key is never in the page HTML. The page shows `dr_live_<keyId>.••••••••`; **Show** and **Copy key** fetch it with `POST /admin/projects/:id/api-key`, which needs the admin session and the CSRF token and answers with `Cache-Control: no-store`.
- `apiKeyEncrypted` is `select: false`, so ordinary reads, the config cache and API responses never carry it.
- Rotate and regenerate replace it; revoke clears it.

## Considered Options

- **Keep "shown once" (ADR 0003)**: the safest, but a lost key forces a rotation and a coordinated client update.
- **Store the raw key in plaintext**: simplest, but anyone who reads the database gets every key.

## Consequences

- Anyone with both a copy of the database and `ENCRYPTION_KEY` can recover every API key. Before, they could not. Guard `ENCRYPTION_KEY` as you already do for webhook URLs.
- Changing `ENCRYPTION_KEY` makes the stored keys unreadable (the API keys still work); rotate each key to make it copyable again.
- Keys made before this change were never stored, so they can't be recovered. The page says so; rotating the key once fixes it.
