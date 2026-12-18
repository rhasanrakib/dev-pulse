import type {
  IntegrationChannel,
  IntegrationProvider,
} from '../../modules/integrations/interfaces/integration-provider.interface';
import { INTEGRATION_PROVIDERS } from '../constants/integration-channel.constants';

const CHANNEL_BY_PROVIDER: Record<IntegrationProvider, IntegrationChannel> = {
  discord: 'chat',
  slack: 'chat',
  smtp: 'email',
  sms_http: 'sms',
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
