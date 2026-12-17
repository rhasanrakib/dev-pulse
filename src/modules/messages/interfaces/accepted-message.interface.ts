export interface AcceptedEmail {
  status: 'accepted';
  messageId: string;
  integration: string;
}

export interface AcceptedSms {
  status: 'accepted';
  integration: string;
  messages: { messageId: string; to: string }[];
}

/** What a Project's API key may read back: status only, never content. */
export interface MessageStatusView {
  id: string;
  channel: 'email' | 'sms';
  status: string;
  error?: string;
  attempts: number;
  createdAt: Date;
  sentAt?: Date;
}
