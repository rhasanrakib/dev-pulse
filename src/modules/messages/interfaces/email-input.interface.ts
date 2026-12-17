import type { MessageJobAttachment } from './message-job-data.interface';

/** An email to accept, from the API (base64) or Compose (uploaded files). */
export interface EmailInput {
  integration?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: { filename: string; contentType?: string; content: Buffer | string }[];
}

export interface SmsInput {
  integration?: string;
  to: string[];
  message: string;
}

/** Attachments after decoding, sanitising and the policy check. */
export type PreparedAttachment = MessageJobAttachment & { size: number };
