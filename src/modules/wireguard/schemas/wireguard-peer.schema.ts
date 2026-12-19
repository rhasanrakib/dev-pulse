import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import { WG_PEER_KINDS, WG_TUNNELS } from '../../../common/constants/wireguard.constants';
import type { WgPeerKind, WgTunnel } from '../../../common/interfaces/wireguard.interface';

export type WireguardPeerDocument = WireguardPeer & Document;

/**
 * A device or Server on the private network (ADR 0011). Only its public key
 * is kept; a device's private key was made in the browser and never sent.
 * Revoked peers are kept for history and so their address is not handed out
 * again for a day.
 */
@Schema({ collection: 'wireguard_peers', timestamps: true })
export class WireguardPeer {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'WireguardNetwork', required: true, index: true })
  networkId!: Types.ObjectId;

  @Prop({ type: String, enum: WG_PEER_KINDS, required: true })
  kind!: WgPeerKind;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ required: true })
  publicKey!: string;

  /** Address on the network, e.g. 10.8.0.2 (a /32 on the hub). */
  @Prop({ required: true })
  wgIp!: string;

  @Prop({ type: String, enum: WG_TUNNELS, default: 'split' })
  tunnel!: WgTunnel;

  /** A Server peer's Server (Phase 3). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', default: null })
  serverId!: Types.ObjectId | null;

  /** Who added it. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'AdminUser', default: null })
  ownerId!: Types.ObjectId | null;

  @Prop({ default: '' })
  ownerName!: string;

  /** False once revoked. */
  @Prop({ default: true })
  active!: boolean;

  @Prop({ type: Date, default: null })
  revokedAt!: Date | null;

  @Prop({ default: '' })
  revokedBy!: string;

  // Last read from the hub's `wg show wg0 dump`
  @Prop({ type: Date, default: null })
  lastHandshakeAt!: Date | null;

  @Prop({ type: String, default: null })
  endpoint!: string | null;

  @Prop({ default: 0 })
  rxBytes!: number;

  @Prop({ default: 0 })
  txBytes!: number;

  createdAt!: Date;
  updatedAt!: Date;
}

export const WireguardPeerSchema = SchemaFactory.createForClass(WireguardPeer);
// Among peers still on the network, an address and a key are used once
WireguardPeerSchema.index({ networkId: 1, wgIp: 1 }, { unique: true, partialFilterExpression: { active: true } });
WireguardPeerSchema.index({ publicKey: 1 }, { unique: true, partialFilterExpression: { active: true } });
