import type { IntegrationProvider } from '../../modules/integrations/interfaces/integration-provider.interface';

export const INTEGRATION_PROVIDERS: IntegrationProvider[] = [
  'discord',
  'slack',
  'smtp',
  'sms_http',
];

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = {
  discord: 'Discord',
  slack: 'Slack',
  smtp: 'Email (SMTP)',
  sms_http: 'SMS (HTTP gateway)',
};

/** Lowercase kebab-case, 2–64 chars: `school-a-smtp`. */
export const INTEGRATION_KEY_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const INTEGRATION_KEY_MAX = 64;
