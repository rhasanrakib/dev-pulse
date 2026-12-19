import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import { SERVER_ROLES } from '../../../common/constants/servers.constants';
import type { ServerRole } from '../interfaces/server.interface';

export type ServerDocument = Server & Document;

/** One tool checked on a Server, e.g. docker. */
export class ServerCheckItem {
  key!: string;
  label!: string;
  ok!: boolean;
  /** Missing but not needed by this Server's roles. */
  optional!: boolean;
  detail!: string;
}

export class ServerCheck {
  at!: Date;
  ok!: boolean;
  error!: string | null;
  os!: string | null;
  items!: ServerCheckItem[];
}

/** The last nginx and certbot scan of a Server. */
export class NginxScanInfo {
  at!: Date;
  /** nginx is installed and its directories could be read. */
  ok!: boolean;
  error!: string | null;
  /** Which of the nginx directories exist. */
  dirs!: string[];
  /** certbot is installed. */
  certbot!: boolean;
  certbotError!: string | null;
}

export class PinnedHostKey {
  algorithm!: string;
  fingerprint!: string;
}

/**
 * A machine Dev Pulse controls over SSH. `build` Servers clone and build
 * images; `run` Servers run Services with Docker Compose. The host key is
 * pinned after the admin confirms it, and a mismatch is always refused.
 */
@Schema({ collection: 'servers', timestamps: true })
export class Server {
  @Prop({ required: true, trim: true, unique: true })
  name!: string;

  @Prop({ required: true, trim: true })
  host!: string;

  @Prop({ default: 22 })
  port!: number;

  @Prop({ required: true, trim: true })
  username!: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'SshKey', required: true, index: true })
  sshKeyId!: Types.ObjectId;

  @Prop({ type: { algorithm: String, fingerprint: String, _id: false }, default: null })
  hostKey!: PinnedHostKey | null;

  /** Read from the server, waiting for the admin to confirm. */
  @Prop({ type: { algorithm: String, fingerprint: String, _id: false }, default: null })
  pendingHostKey!: PinnedHostKey | null;

  /** Run docker, nginx and certbot through `sudo -n` (the user is not root). */
  @Prop({ default: false })
  useSudo!: boolean;

  @Prop({ type: [String], enum: SERVER_ROLES, default: ['build', 'run'] })
  roles!: ServerRole[];

  /** Where Services' compose and env files live on a run Server. */
  @Prop({ default: '/opt/devpulse', trim: true })
  deployRoot!: string;

  @Prop({ type: Object, default: null })
  lastCheck!: ServerCheck | null;

  @Prop({ type: Object, default: null })
  nginxScan!: NginxScanInfo | null;

  /**
   * Dev Pulse reaches this Server over the private network (ADR 0011):
   * SSH goes to `privateHost` instead of `host`. Set only after a test
   * connection over WireGuard worked.
   */
  @Prop({ default: false })
  managePrivately!: boolean;

  /** The Server's address on the private network, e.g. 10.8.0.5. */
  @Prop({ type: String, default: null })
  privateHost!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ServerSchema = SchemaFactory.createForClass(Server);
