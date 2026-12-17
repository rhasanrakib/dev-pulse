/**
 * One BullMQ job per Message. Content is read back from the Message
 * document; only attachments travel in the job, because they are never
 * stored in MongoDB. The job is removed as soon as it ends.
 */
export interface MessageJobData {
  messageId: string;
  attachments?: MessageJobAttachment[];
}

export interface MessageJobAttachment {
  filename: string;
  contentType: string;
  /** base64 */
  content: string;
}

export interface MessageJobResult {
  sent?: boolean;
  dropped?: 'message-missing' | 'already-sent' | 'integration-unavailable';
}
