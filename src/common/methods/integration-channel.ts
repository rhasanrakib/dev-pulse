import type {
  IntegrationChannel,
  IntegrationProvider,
} from '../../modules/integrations/interfaces/integration-provider.interface';

export const INTEGRATION_PROVIDERS: IntegrationProvider[] = [
  'discord',
  'slack',
  'smtp',
  'sms_http',
];

const CHANNEL_BY_PROVIDER: Record<IntegrationProvider, IntegrationChannel> = {
  discord: 'chat',
  slack: 'chat',
  smtp: 'email',
  sms_http: 'sms',
};

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = {
  discord: 'Discord',
  slack: 'Slack',
  smtp: 'Email (SMTP)',
  sms_http: 'SMS (HTTP gateway)',
};

export function isIntegrationProvider(value: unknown): value is IntegrationProvider {
  return (
    typeof value === 'string' &&
    (INTEGRATION_PROVIDERS as string[]).includes(value)
  );
}

/** The Channel a Provider belongs to. */
export function channelOf(provider: IntegrationProvider): IntegrationChannel {
  return CHANNEL_BY_PROVIDER[provider];
}

/** Providers that send to a chat webhook through the Routing Matrix. */
export function isChatProvider(provider: IntegrationProvider): boolean {
  return channelOf(provider) === 'chat';
}

/** Lowercase kebab-case, 2–64 chars: `school-a-smtp`. */
export const INTEGRATION_KEY_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const INTEGRATION_KEY_MAX = 64;
