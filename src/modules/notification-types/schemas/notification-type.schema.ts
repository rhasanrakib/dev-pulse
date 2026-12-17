import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type NotificationTypeDocument = NotificationType & Document;

export const NOTIFICATION_TYPE_KEY_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

@Schema({
  collection: 'notification_types',
  timestamps: true,
})
export class NotificationType {
  @Prop({ type: Types.ObjectId, ref: 'Project', required: true, index: true })
  projectId!: Types.ObjectId;

  @Prop({
    required: true,
    trim: true,
    match: NOTIFICATION_TYPE_KEY_REGEX,
  })
  key!: string;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ default: '', trim: true })
  description!: string;

  @Prop({ default: true, index: true })
  enabled!: boolean;

  /** True when created by the first Notification sent with this key. */
  @Prop({ default: false })
  autoRegistered!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}

export const NotificationTypeSchema =
  SchemaFactory.createForClass(NotificationType);

NotificationTypeSchema.index({ projectId: 1, key: 1 }, { unique: true });
