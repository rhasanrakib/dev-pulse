import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import type { WgFwWanted } from '../../../common/interfaces/wireguard.interface';

export type WireguardFirewallDocument = WireguardFirewall & Document;

/** The last outcome of applying a Server's firewall. */
export class WireguardFirewallResult {
  at!: Date;
  ok!: boolean;
  /** Undone (by Dev Pulse or by the server's timer) because the test connection failed. */
  reverted!: boolean;
  message!: string;
}

/**
 * Who may reach each port on a Server, as last applied and confirmed (ADR
 * 0013). Ports not listed are public. Rules live in Dev Pulse's own chains.
 */
@Schema({ collection: 'wireguard_firewalls', timestamps: true })
export class WireguardFirewall {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true, unique: true })
  serverId!: Types.ObjectId;

  @Prop({ type: [{ proto: String, port: Number, exposure: String, _id: false }], default: [] })
  ports!: WgFwWanted[];

  /** SSH only on wg0. */
  @Prop({ default: false })
  sshLockdown!: boolean;

  @Prop({ type: Date, default: null })
  appliedAt!: Date | null;

  @Prop({ default: '' })
  appliedBy!: string;

  @Prop({ type: Object, default: null })
  lastResult!: WireguardFirewallResult | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const WireguardFirewallSchema = SchemaFactory.createForClass(WireguardFirewall);
