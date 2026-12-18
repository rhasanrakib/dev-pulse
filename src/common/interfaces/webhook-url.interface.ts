export type IntegrationProviderType = 'discord' | 'slack';

export interface WebhookValidationOptions {
  allowCustomHosts: boolean;
  isProduction: boolean;
}
