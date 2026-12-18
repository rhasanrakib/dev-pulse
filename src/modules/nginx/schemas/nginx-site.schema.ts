import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type NginxSiteDocument = NginxSite & Document;

/**
 * A snapshot of one file in a Server's nginx directories, as the last scan
 * read it. Edits check `sha256` against the live file first, so a change
 * made on the server since the scan is never overwritten.
 */
@Schema({ collection: 'nginx_sites', timestamps: true })
export class NginxSite {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true, index: true })
  serverId!: Types.ObjectId;

  /** Absolute path, inside /etc/nginx/{sites-available,sites-enabled,conf.d}. */
  @Prop({ required: true })
  path!: string;

  @Prop({ required: true })
  dir!: string;

  @Prop({ required: true })
  name!: string;

  /** Loaded by nginx: linked from sites-enabled, inside it, or a conf.d *.conf file. */
  @Prop({ default: false })
  enabled!: boolean;

  /** Symbolic links in sites-enabled that point here. */
  @Prop({ type: [String], default: [] })
  enabledBy!: string[];

  /** Null when the file was too large to read. */
  @Prop({ type: String, default: null })
  content!: string | null;

  @Prop({ default: 0 })
  size!: number;

  @Prop({ type: String, default: null })
  sha256!: string | null;

  @Prop({ type: [String], default: [] })
  serverNames!: string[];

  @Prop({ type: [String], default: [] })
  listen!: string[];

  @Prop({ type: [String], default: [] })
  proxyPass!: string[];

  @Prop({ type: String, default: null })
  root!: string | null;

  @Prop({ type: String, default: null })
  redirect!: string | null;

  @Prop({ type: String, default: null })
  sslCertificate!: string | null;

  /** The Project whose app's domains this site serves. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Project', default: null, index: true })
  projectId!: Types.ObjectId | null;

  @Prop({ required: true })
  scannedAt!: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export const NginxSiteSchema = SchemaFactory.createForClass(NginxSite);
NginxSiteSchema.index({ serverId: 1, path: 1 }, { unique: true });
