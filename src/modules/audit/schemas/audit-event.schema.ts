import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type AuditEventDocument = AuditEvent & Document;

/**
 * Who changed what, and when (ADR 0012). Only changes to Servers' network
 * access are recorded for now: the private network, its devices and the
 * firewall. Never holds a secret.
 */
@Schema({ collection: 'audit_events', timestamps: { createdAt: 'at', updatedAt: false } })
export class AuditEvent {
  /** The Area it belongs to, e.g. `servers`. */
  @Prop({ required: true, index: true })
  area!: string;

  /** What happened, e.g. `private-network.hub.enable`. */
  @Prop({ required: true })
  action!: string;

  @Prop({ required: true })
  outcome!: 'ok' | 'failed';

  /** The User's name or email at the time. */
  @Prop({ required: true })
  actor!: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'AdminUser', default: null })
  actorId!: Types.ObjectId | null;

  /** What it was done to, as shown (e.g. a Server's name). */
  @Prop({ required: true })
  target!: string;

  @Prop({ type: SchemaTypes.ObjectId, default: null, index: true })
  targetId!: Types.ObjectId | null;

  /** One line of detail, e.g. "UDP 51820, 10.8.0.1"; or why it failed. */
  @Prop({ default: '' })
  detail!: string;

  at!: Date;
}

export const AuditEventSchema = SchemaFactory.createForClass(AuditEvent);
AuditEventSchema.index({ at: -1 });
