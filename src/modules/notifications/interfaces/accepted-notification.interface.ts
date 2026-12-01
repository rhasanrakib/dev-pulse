export interface AcceptedNotification {
  status: 'accepted';
  queued: number;
  message?: string;
}
