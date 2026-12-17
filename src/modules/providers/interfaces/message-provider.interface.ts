import type { ProviderSendResult } from './notification-provider.interface';

export interface EmailAttachmentPayload {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface EmailPayload {
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  attachments: EmailAttachmentPayload[];
}

export interface SmsPayload {
  /** E.164, e.g. +8801711000000 */
  to: string;
  message: string;
}

/** Outcome of one email or SMS send; same classification as webhooks. */
export interface MessageSendResult extends ProviderSendResult {
  /** SMTP Message-ID, when the provider returns one. */
  providerMessageId?: string;
  /** Recipients the SMTP server refused while accepting the others. */
  rejectedRecipients?: string[];
}
