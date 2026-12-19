import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { WG_DEFAULT_NETWORK_NAME, WG_DEFAULT_SUBNET } from '../../../common/constants/wireguard.constants';

export type WireguardNetworkDocument = WireguardNetwork & Document;

/**
 * The organization's private network (ADR 0011). There is exactly one; it
 * is created the first time someone opens the Private network page.
 */
@Schema({ collection: 'wireguard_networks', timestamps: true })
export class WireguardNetwork {
  @Prop({ required: true, trim: true, default: WG_DEFAULT_NETWORK_NAME })
  name!: string;

  /** IPv4 CIDR the hub and every peer get an address from. Fixed once a hub exists. */
  @Prop({ required: true, default: WG_DEFAULT_SUBNET })
  subnet!: string;

  /** Always `default`: makes a second network impossible. */
  @Prop({ required: true, unique: true, default: 'default' })
  key!: string;

  @Prop({ default: '' })
  createdBy!: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export const WireguardNetworkSchema = SchemaFactory.createForClass(WireguardNetwork);
