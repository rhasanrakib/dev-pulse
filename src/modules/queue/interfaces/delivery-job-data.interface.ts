import type { NotificationPayload } from '../../providers/interfaces/notification-provider.interface';

/**
 * One Delivery = one Notification to one Integration. The target is frozen
 * at accept time; only the Integration's state and credentials are re-read
 * by the worker.
 */
export interface DeliveryJobData {
  projectId: string;
  integrationId: string;
  /**
   * The Project's Discord bot identity, frozen at accept time. Overrides the
   * Integration's username / avatar on Discord; ignored by other Providers.
   */
  discordBot?: { username?: string; avatarUrl?: string };
  notification: Required<
    Pick<NotificationPayload, 'title' | 'message' | 'priority' | 'projectName' | 'notificationType'>
  > &
    Pick<NotificationPayload, 'metadata'>;
}
