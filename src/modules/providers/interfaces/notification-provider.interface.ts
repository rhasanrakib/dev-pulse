export type NotificationPriority = 'critical' | 'high' | 'normal' | 'low';

export type ProviderName = 'discord' | 'slack';

export type NotificationMetadata = Record<
  string,
  string | number | boolean | null
>;

export interface NotificationPayload {
  title: string;
  message: string;
  priority?: NotificationPriority;
  projectName?: string;
  notificationType?: string;
  metadata?: NotificationMetadata;
}

/**
 * How an outbound webhook call ended:
 * - `success`: 2xx
 * - `rate_limited`: 429, retry after `retryAfterSeconds` (capped at 60s)
 * - `permanent`: non-429 4xx (and unexpected 3xx) — never retry
 * - `transient`: 5xx, network error, or timeout — retry with backoff
 */
export type ProviderSendOutcome =
  | 'success'
  | 'rate_limited'
  | 'permanent'
  | 'transient';

export interface ProviderSendResult {
  outcome: ProviderSendOutcome;
  success: boolean;
  retryable: boolean;
  statusCode?: number;
  retryAfterSeconds?: number;
  /** Sanitized, admin-safe reason. Never contains the webhook URL or payload. */
  error?: string;
}

/**
 * Per-Integration bot identity. Which keys apply depends on the Provider:
 * Discord uses `username` + `avatarUrl`; Slack uses `username` + one of
 * `iconUrl` / `iconEmoji`.
 */
export interface IntegrationProviderConfig {
  username?: string;
  avatarUrl?: string;
  iconUrl?: string;
  iconEmoji?: string;
}

export interface NotificationProvider {
  readonly providerName: ProviderName;

  send(
    webhookUrl: string,
    payload: NotificationPayload,
    config?: IntegrationProviderConfig,
  ): Promise<ProviderSendResult>;
}
