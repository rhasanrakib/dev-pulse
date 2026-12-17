import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type CloudflareTokenDocument = CloudflareToken & Document;

/** The result of the last time the token was used to list zones. */
@Schema({ _id: false })
export class CloudflareTokenCheck {
  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ required: true })
  ok!: boolean;

  @Prop({ type: String, default: null })
  error!: string | null;

  @Prop({ default: 0 })
  zones!: number;
}
const CloudflareTokenCheckSchema = SchemaFactory.createForClass(CloudflareTokenCheck);

/**
 * A Cloudflare API token Dev Pulse uses to list zones and edit their DNS
 * records. Encrypted at rest; never shown again or logged.
 */
@Schema({ collection: 'cloudflare_tokens', timestamps: true })
export class CloudflareToken {
  @Prop({ required: true, trim: true, unique: true })
  name!: string;

  @Prop({ required: true })
  tokenEncrypted!: string;

  /** The last four characters, to tell tokens apart. */
  @Prop({ required: true })
  tokenHint!: string;

  @Prop({ type: CloudflareTokenCheckSchema, default: null })
  lastCheck!: CloudflareTokenCheck | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CloudflareTokenSchema = SchemaFactory.createForClass(CloudflareToken);
