import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ProjectTagDocument = ProjectTag & Document;

/** A label that groups Projects on the Projects page. A Project has at most one. */
@Schema({ collection: 'project_tags', timestamps: true })
export class ProjectTag {
  /** As first typed, e.g. "Payments". */
  @Prop({ required: true, trim: true, maxlength: 40 })
  name!: string;

  /** The name in lowercase, so "payments" and "Payments" are one tag. */
  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  key!: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ProjectTagSchema = SchemaFactory.createForClass(ProjectTag);
