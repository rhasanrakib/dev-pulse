import type { IntegrationProvider } from './integration-provider.interface';

export interface CachedIntegration {
  id: string;
  name: string;
  provider: IntegrationProvider;
  credentialsEncrypted: string;
  config: Record<string, any>;
  enabled: boolean;
  projectIds: string[];
}
