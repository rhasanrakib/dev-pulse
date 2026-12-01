export interface RoutingMatrix {
  types: Array<{ id: string; key: string; name: string; enabled: boolean }>;
  integrations: Array<{
    id: string;
    name: string;
    provider: string;
    enabled: boolean;
  }>;
  /** `${typeId}:${integrationId}` for every enabled Route */
  enabledCells: Set<string>;
}
