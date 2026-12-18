/**
 * SSRF guard for admin-configured Email (SMTP) and SMS (HTTP gateway) hosts.
 * Unlike chat webhooks there is no fixed host allowlist, so the rule is:
 * only public unicast addresses, checked when the Integration is saved and
 * again before every send (DNS can change in between).
 *
 * `allowPrivate` is the non-production `ALLOW_CUSTOM_WEBHOOK_HOSTS` escape
 * hatch, used by tests and local mail catchers.
 */
export interface ProviderHostOptions {
  allowPrivate: boolean;
}
