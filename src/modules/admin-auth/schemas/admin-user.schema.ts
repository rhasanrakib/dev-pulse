import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { AREAS, LEVELS, ROLES } from '../../../common/constants/access.constants';
import type { Access, Role } from '../../../common/interfaces/access.interface';
import type { UserStatus } from '../interfaces/admin-user.interface';

export type AdminUserDocument = AdminUser & Document;

/** A pending invitation. Only the hash of its token is kept. */
@Schema({ _id: false })
export class UserInvite {
  @Prop({ required: true })
  tokenHash!: string;

  @Prop({ required: true })
  expiresAt!: Date;

  @Prop({ type: String, default: null })
  invitedBy!: string | null;
}

/** The User's authenticator app. The secret is encrypted with ENCRYPTION_KEY. */
@Schema({ _id: false })
export class UserTotp {
  @Prop({ type: String, required: true })
  secretEncrypted!: string;

  @Prop({ type: Date, required: true })
  enabledAt!: Date;

  /** The last time step a code was accepted for, so no code works twice. */
  @Prop({ type: Number, default: -1 })
  lastStep!: number;
}

const accessDefinition = Object.fromEntries(
  AREAS.map((a) => [a, { type: String, enum: LEVELS, default: 'none' }]),
);

/** A person who can sign in to the admin panel. */
@Schema({ collection: 'admin_users', timestamps: true })
export class AdminUser {
  /** Sign-in name; lowercase. Missing only on accounts from before emails. */
  @Prop({ type: String, trim: true, lowercase: true, unique: true, sparse: true })
  email?: string;

  @Prop({ type: String, trim: true, default: null })
  name!: string | null;

  /** Old sign-in name, kept only until the account has an email. */
  @Prop({ type: String, trim: true, unique: true, sparse: true })
  username?: string;

  /** argon2id hash; null until an invitation is accepted. */
  @Prop({ type: String, default: null })
  passwordHash!: string | null;

  @Prop({ type: String, enum: ROLES, default: 'custom' })
  role!: Role;

  @Prop({ type: accessDefinition, default: () => ({}) })
  access!: Access;

  @Prop({ type: String, enum: ['invited', 'active'], default: 'active' })
  status!: UserStatus;

  @Prop({ type: SchemaFactory.createForClass(UserInvite), default: null })
  invite!: UserInvite | null;

  @Prop({ type: SchemaFactory.createForClass(UserTotp), default: null })
  totp!: UserTotp | null;

  /** sha256 hashes of the unused recovery codes. */
  @Prop({ type: [String], default: [] })
  recoveryCodes!: string[];

  /** Raised to sign the User out of every session. */
  @Prop({ type: Number, default: 0 })
  sessionVersion!: number;

  @Prop({ type: Date, default: null })
  lastSignInAt!: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const AdminUserSchema = SchemaFactory.createForClass(AdminUser);
AdminUserSchema.index({ 'invite.tokenHash': 1 }, { sparse: true });
