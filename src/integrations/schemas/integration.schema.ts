import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type IntegrationDocument = Integration & Document;

export type IntegrationProvider = 'discord' | 'slack';

@Schema({
  collection: 'integrations',
  timestamps: true,
})
export class Integration {
  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({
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

  createdAt!: Date;
  updatedAt!: Date;
}

export const IntegrationSchema = SchemaFactory.createForClass(Integration);
