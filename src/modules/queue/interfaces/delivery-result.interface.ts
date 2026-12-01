export type DeliveryResult =
  | { delivered: true; statusCode?: number }
  | {
      dropped:
        | 'integration-missing'
        | 'integration-disabled'
        | 'integration-unassigned';
    };
