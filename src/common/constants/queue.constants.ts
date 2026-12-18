import type { NotificationPriority } from '../../modules/providers/interfaces/notification-provider.interface';

export const DELIVERY_QUEUE_NAME = 'devrelay-notifications';

export const DELIVERY_JOB_NAME = 'deliver-notification';

export const DELIVERY_ATTEMPTS = 3;

export const DELIVERY_BACKOFF_BASE_MS = 2000;

/** Custom backoff type: exponential from 2s, or `Retry-After` for a 429. */
export const DELIVERY_BACKOFF_TYPE = 'devrelay';

/** BullMQ priority: lower number is served first. */
export const BULLMQ_PRIORITY: Record<NotificationPriority, number> = {
  critical: 1,
  high: 2,
  normal: 3,
  low: 4,
};
