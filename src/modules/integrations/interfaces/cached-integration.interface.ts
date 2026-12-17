import type { IntegrationProvider } from './integration-provider.interface';

export interface CachedIntegration {
  id: string;
  name: string;
  provider: IntegrationProvider;
  /** Email / SMS only. */
  key: string | null;
  credentialsEncrypted: string;
  config: Record<string, any>;
  enabled: boolean;
  projectIds: string[];
}
