export type NotificationPriority = 'critical' | 'high' | 'normal' | 'low';

export interface NotificationPayload {
  title: string;
  message: string;
  priority?: NotificationPriority;
  projectName?: string;
  notificationType?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ProviderSendResult {
  success: boolean;
  statusCode?: number;
  retryable: boolean;
  retryAfterSeconds?: number;
  error?: string;
}

export interface NotificationProvider {
  readonly providerName: 'discord' | 'slack';

  send(
    webhookUrl: string,
    payload: NotificationPayload,
    config?: Record<string, any>,
  ): Promise<ProviderSendResult>;
}
