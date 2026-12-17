# Structured API Keys with HMAC-SHA256 and Immediate Rotation

> Partly superseded by [ADR 0007](0007-keep-api-keys-encrypted-so-admins-can-copy-them-again.md): the raw key is now also kept encrypted so admins can copy it again. Verification is unchanged.

Every inbound **Notification** request must authenticate its **Project** in O(1) time via Redis without storing raw API keys in MongoDB or using raw secrets as Redis keys. We decided to issue structured keys in the format `dr_live_<keyId>.<secret>`, storing the non-secret `<keyId>` as an indexed lookup identifier and verifying `<secret>` against a server-peppered HMAC-SHA256 digest, with immediate cutover on rotation and nullable key fields for revocation.

## Considered Options

- **Password-hashing KDFs (bcrypt / Argon2)** — appropriate for low-entropy admin passwords, but unnecessarily CPU-expensive on every high-throughput API request given that API keys are high-entropy random tokens.
- **Unstructured keys hashed with deterministic SHA-256** — enables O(1) lookup by digest, but lacks a non-secret key identifier for safe logging, cache keys, and troubleshooting.
- **Dual-key grace period on rotation** — reduces client cutover friction, but increases schema/cache complexity and leaves compromised keys active longer than desired.

## Consequences

- External **Projects** must treat the full `dr_live_<keyId>.<secret>` string as an opaque bearer token; changing the key format later requires coordinated re-issuance.
- Rotating a **Project**'s key invalidates the previous key synchronously in both MongoDB and Redis; revoking a key clears `apiKeyId` and `apiKeyHash` while leaving the **Project** record intact.
