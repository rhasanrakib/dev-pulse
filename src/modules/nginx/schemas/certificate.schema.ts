import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type CertificateDocument = Certificate & Document;

/** A certbot certificate on a Server, from the last `certbot certificates`. */
@Schema({ collection: 'certificates', timestamps: true })
export class Certificate {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true, index: true })
  serverId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ type: [String], default: [] })
  domains!: string[];

  @Prop({ type: Date, default: null })
  expiresAt!: Date | null;

  @Prop({ type: String, default: null })
  certPath!: string | null;

  @Prop({ required: true })
  scannedAt!: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CertificateSchema = SchemaFactory.createForClass(Certificate);
CertificateSchema.index({ serverId: 1, name: 1 }, { unique: true });
