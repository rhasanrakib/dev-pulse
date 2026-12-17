# Keep a 30-day Message log for email and SMS

**Projects** can now send email (SMTP) and SMS (HTTP gateway) through DevRelay. Unlike a **Notification**, a **Message** goes to a person, not to a team channel. When it goes wrong, someone has to answer questions like "did the OTP go out?" or "which address did the invoice go to?", and only the content and the recipients answer them. We decided to store each Message (recipients, subject, text and HTML bodies, SMS text, status, attempts and the sanitised error) in a `messages` collection. A TTL index deletes each entry `MESSAGE_LOG_RETENTION_DAYS` (default 30) after it was created. **Attachment bytes are never stored**: only the filename, content type and size are kept. The files exist only inside the Redis job until it finishes, and the job is pruned at once, as ADR 0001 requires for Notification jobs.

ADR 0001 still governs Notifications: their content and Delivery history are never stored. The `messages` collection must never hold a Notification, and `no-storage.e2e-spec.ts` checks that.

## Considered Options

- **No log, as for Notifications**: nothing to leak, but a failed OTP or invoice could not be diagnosed, and the calling service would have to keep its own log of every send.
- **Status-only log (no content or recipients)**: answers "was it sent?" but not "to whom?" or "with what text?", which are the usual support questions.
- **Store attachments too**: retry would work for every email, but it would make DevRelay a file store holding invoices and reports for 30 days, with large documents in MongoDB. The caller already has the file and can send again.

## Consequences

- MongoDB now holds personal data (email addresses, phone numbers, message text) for up to 30 days. Shorten `MESSAGE_LOG_RETENTION_DAYS` if policy requires; the TTL index applies it to new entries.
- `GET /api/v1/messages/:id` returns status only, never recipients or content, so a leaked Project key cannot read the log. Content is visible only in the admin UI.
- An email with attachments cannot be retried from the admin UI; the caller must send it again.
- Deleting a Project deletes its Messages.
- The API can accept up to `EMAIL_MAX_BODY_BYTES` (default 15 MB) on `/api/v1/emails` only, and those bytes sit in Redis until the job ends.
