import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type NotificationRouteDocument = NotificationRoute & Document;

@Schema({
  collection: 'notification_routes',
  timestamps: true,
})
export class NotificationRoute {
  @Prop({ type: Types.ObjectId, ref: 'Project', required: true })
  projectId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'NotificationType', required: true, index: true })
  notificationTypeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Integration', required: true, index: true })
  integrationId!: Types.ObjectId;

  @Prop({ default: false })
  enabled!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}

export const NotificationRouteSchema =
  SchemaFactory.createForClass(NotificationRoute);

NotificationRouteSchema.index(
  { projectId: 1, notificationTypeId: 1, integrationId: 1 },
  { unique: true },
);
