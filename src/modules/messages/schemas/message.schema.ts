import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import type {
  MessageSource,
  MessageStatus,
} from '../interfaces/message-status.interface';
import type { MessageChannel } from '../../integrations/interfaces/integration-provider.interface';

export type MessageDocument = Message & Document;

@Schema({ _id: false })
export class MessageAttachment {
  @Prop({ required: true })
  filename!: string;

  @Prop({ required: true })
  contentType!: string;

  @Prop({ required: true })
  size!: number;
}
const MessageAttachmentSchema = SchemaFactory.createForClass(MessageAttachment);

/**
 * One email, or one SMS to one phone number. Unlike Notifications, Messages
 * are logged (ADR 0005), bodies included, until `expiresAt` (TTL). Attachment
 * bytes are never stored: only filename, type and size.
 */
@Schema({ collection: 'messages', timestamps: true })
export class Message {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Project', required: true })
  projectId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Integration', required: true })
  integrationId!: Types.ObjectId;

  /** Kept so the log still reads well after the Integration is renamed or deleted. */
  @Prop({ required: true })
  integrationKey!: string;

  @Prop({ type: String, required: true, enum: ['email', 'sms'] })
  channel!: MessageChannel;

  @Prop({ type: String, required: true, enum: ['api', 'admin'] })
  source!: MessageSource;

  @Prop({ type: String, required: true, enum: ['queued', 'sending', 'sent', 'failed'], default: 'queued' })
  status!: MessageStatus;

  // Email
  @Prop({ type: [String], default: [] })
  to!: string[];

  @Prop({ type: [String], default: [] })
  cc!: string[];

  @Prop({ type: [String], default: [] })
  bcc!: string[];

  @Prop({ type: String, default: null })
  replyTo!: string | null;

  @Prop({ type: String, default: null })
  subject!: string | null;

  @Prop({ type: String, default: null })
  text!: string | null;

  @Prop({ type: String, default: null })
  html!: string | null;

  @Prop({ type: [MessageAttachmentSchema], default: [] })
  attachments!: MessageAttachment[];

  // SMS
  @Prop({ type: String, default: null })
  phone!: string | null;

  @Prop({ type: String, default: null })
  body!: string | null;

  // Outcome
  @Prop({ type: String, default: null })
  providerMessageId!: string | null;

  @Prop({ type: [String], default: [] })
  rejectedRecipients!: string[];

  /** Sanitised, admin-safe. Set on failure, or while a retry is pending. */
  @Prop({ type: String, default: null })
  error!: string | null;

  @Prop({ default: 0 })
  attempts!: number;

  @Prop({ type: Date, default: null })
  sentAt!: Date | null;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export const MessageSchema = SchemaFactory.createForClass(Message);

MessageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
MessageSchema.index({ projectId: 1, createdAt: -1 });
MessageSchema.index({ status: 1, createdAt: -1 });
MessageSchema.index({ createdAt: -1 });
MessageSchema.index({ to: 1 });
MessageSchema.index({ phone: 1 });
