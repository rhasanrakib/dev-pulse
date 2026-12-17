import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type SshKeyDocument = SshKey & Document;

/**
 * A key pair Dev Pulse uses to log in to Servers or to clone repos (as a
 * deploy key). The private half is encrypted and never shown again.
 */
@Schema({ collection: 'ssh_keys', timestamps: true })
export class SshKey {
  @Prop({ required: true, trim: true, unique: true })
  name!: string;

  @Prop({ required: true })
  algorithm!: string;

  /** One OpenSSH line: `ssh-ed25519 AAAA… devpulse:<name>`. */
  @Prop({ required: true })
  publicKey!: string;

  /** `SHA256:<base64>`, as `ssh-keygen -lf` prints it. */
  @Prop({ required: true })
  fingerprint!: string;

  @Prop({ required: true })
  privateKeyEncrypted!: string;

  @Prop({ type: String, enum: ['generated', 'imported'], required: true })
  origin!: 'generated' | 'imported';

  createdAt!: Date;
  updatedAt!: Date;
}

export const SshKeySchema = SchemaFactory.createForClass(SshKey);
