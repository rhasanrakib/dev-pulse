export interface AcceptedNotification {
  status: 'accepted';
  queued: number;
  message?: string;
  /** Set when this Notification auto-registered its Notification Type. */
  typeRegistered?: boolean;
}
