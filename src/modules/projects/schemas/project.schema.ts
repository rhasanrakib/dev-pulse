import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type ProjectDocument = Project & Document;

@Schema({
  collection: 'projects',
  timestamps: true,
})
export class Project {
  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
    index: true,
  })
  slug!: string;

  @Prop({ default: '', trim: true })
  description!: string;

  @Prop({
    type: String,
    default: null,
  })
  apiKeyId!: string | null;

  @Prop({ type: String, default: null })
  apiKeyHash!: string | null;

  @Prop({ default: true, index: true })
  enabled!: boolean;

  @Prop({ type: [String], default: [] })
  allowedIps!: string[];

  /**
   * Email / SMS Integration used when an API request names none. Must be an
   * assigned Integration of that channel; cleared when it is unassigned or
   * deleted.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Integration', default: null })
  defaultEmailIntegrationId!: Types.ObjectId | null;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Integration', default: null })
  defaultSmsIntegrationId!: Types.ObjectId | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ProjectSchema = SchemaFactory.createForClass(Project);

// Partial unique index ensures unlimited projects can have apiKeyId: null (revoked)
// while every non-null string apiKeyId remains strictly unique.
ProjectSchema.index(
  { apiKeyId: 1 },
  {
    unique: true,
    partialFilterExpression: { apiKeyId: { $type: 'string' } },
  },
);
