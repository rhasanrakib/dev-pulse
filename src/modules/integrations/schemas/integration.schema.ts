import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import type { IntegrationProvider } from '../interfaces/integration-provider.interface';

export type IntegrationDocument = Integration & Document;

@Schema({
  collection: 'integrations',
  timestamps: true,
})
export class Integration {
  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({
    // Explicit type: SWC emits `Object` as design:type for union aliases.
    type: String,
    required: true,
    enum: ['discord', 'slack'],
    index: true,
  })
  provider!: IntegrationProvider;

  @Prop({ required: true })
  credentialsEncrypted!: string;

  @Prop({ type: Object, default: {} })
  config!: Record<string, any>;

  @Prop({ default: true, index: true })
  enabled!: boolean;

  /**
   * Projects this Integration belongs to. Only these Projects can route to
   * it. Create and edit require at least one; it can become empty when its
   * last Project is deleted.
   */
  @Prop({ type: [{ type: Types.ObjectId, ref: 'Project' }], default: [], index: true })
  projectIds!: Types.ObjectId[];

  createdAt!: Date;
  updatedAt!: Date;
}

export const IntegrationSchema = SchemaFactory.createForClass(Integration);
