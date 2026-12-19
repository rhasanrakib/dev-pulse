import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import { WG_FIREWALL_MODES, WG_HUB_STATUSES } from '../../../common/constants/wireguard.constants';
import type { WgFirewallMode, WgHubStatus } from '../../../common/interfaces/wireguard.interface';

export type WireguardHubDocument = WireguardHub & Document;

/** What the last status read found on the hub. */
export class WireguardHubCheck {
  at!: Date;
  installed!: boolean;
  up!: boolean;
  enabled!: boolean;
  error!: string | null;
}

/**
 * The managed Server that runs wg0 for the network; every peer connects to
 * it. Only its public key is kept: the private key never leaves the server.
 */
@Schema({ collection: 'wireguard_hubs', timestamps: true })
export class WireguardHub {
  /** One hub per network (no mesh). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'WireguardNetwork', required: true, unique: true })
  networkId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true, unique: true })
  serverId!: Types.ObjectId;

  @Prop({ type: String, enum: WG_HUB_STATUSES, required: true, default: 'enabling' })
  status!: WgHubStatus;

  /** Set once the server reported it. */
  @Prop({ type: String, default: null })
  publicKey!: string | null;

  @Prop({ required: true })
  listenPort!: number;

  /** Host devices and servers connect to: the Server's SSH host for now. */
  @Prop({ required: true })
  endpoint!: string;

  /** The hub's address on the network, e.g. 10.8.0.1. */
  @Prop({ required: true })
  wgIp!: string;

  @Prop({ type: String, enum: WG_FIREWALL_MODES, required: true })
  firewall!: WgFirewallMode;

  /** Routes between peers and NATs full-tunnel traffic (iptables was there). */
  @Prop({ default: false })
  forward!: boolean;

  @Prop({ type: Object, default: null })
  lastCheck!: WireguardHubCheck | null;

  @Prop({ type: String, default: null })
  lastError!: string | null;

  @Prop({ default: '' })
  enabledBy!: string;

  @Prop({ type: Date, default: null })
  enabledAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const WireguardHubSchema = SchemaFactory.createForClass(WireguardHub);
