/** Fields of the Compose form kept across a failed send (never attachments). */
export interface ComposeDraft {
  channel: 'email' | 'sms';
  projectId: string;
  integrationId: string;
  to: string;
  cc?: string;
  bcc?: string;
  replyTo?: string;
  subject?: string;
  text?: string;
  html?: string;
  message?: string;
}

export interface MessageListFilter {
  projectId?: string;
  channel?: string;
  status?: string;
  q?: string;
  page?: number;
}
