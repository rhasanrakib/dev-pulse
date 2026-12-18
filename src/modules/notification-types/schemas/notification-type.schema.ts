import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { NOTIFICATION_TYPE_KEY_REGEX } from '../../../common/constants/notification-types.constants';

export type NotificationTypeDocument = NotificationType & Document;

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
