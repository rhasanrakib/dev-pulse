import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type AppSettingDocument = AppSetting & Document;

/** Panel-wide choices made by admins (not secrets). One document per key. */
@Schema({ collection: 'app_settings', timestamps: true })
export class AppSetting {
  @Prop({ required: true, unique: true })
  key!: string;

  /** For `account-email`: the Email Integration that sends account mail. */
  @Prop({ type: SchemaTypes.ObjectId, default: null })
  integrationId!: Types.ObjectId | null;
}

export const AppSettingSchema = SchemaFactory.createForClass(AppSetting);
