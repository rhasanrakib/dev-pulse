import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as argon2 from 'argon2';
import { AdminUser, AdminUserDocument } from '../schemas/admin-user.schema';
import { normalizeAccess } from '../../../common/methods/access';
import type { Access, Role } from '../../../common/interfaces/access.interface';
import { normalizeEmail } from '../../../common/methods/auth-token';
import type { CurrentUser, SessionUser } from '../interfaces/admin-user.interface';
import { AppConfigService } from '../../config/app-config.service';

const HASH_OPTIONS = { type: argon2.argon2id } as const;

/**
 * Passwords and sign-in. Passwords are kept only as argon2id hashes (one
 * way: nobody, Dev Pulse included, can read them back).
 */
@Injectable()
export class AdminAuthService {
  /** Checked when no account matches, so a wrong email takes as long as a wrong password. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    @InjectModel(AdminUser.name)
    private readonly adminUserModel: Model<AdminUserDocument>,
    private readonly config: AppConfigService,
  ) {}

  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, HASH_OPTIONS);
  }

  private async verify(hash: string | null, password: string): Promise<boolean> {
    try {
      if (hash) return await argon2.verify(hash, password);
      this.dummyHash ??= argon2.hash('no account has this password', HASH_OPTIONS);
      await argon2.verify(await this.dummyHash, password);
    } catch {
      // A broken hash never signs anyone in
    }
    return false;
  }

  /**
   * The active User with this email (or, for accounts from before emails,
   * this old username) and password; null otherwise. Upgrades the hash when
   * it was made with older settings.
   */
  async validateUser(login: string, plainPassword: string): Promise<AdminUserDocument | null> {
    const email = normalizeEmail(login);
    const user = email
      ? await this.adminUserModel.findOne({ email })
      : typeof login === 'string' && login.trim()
        ? await this.adminUserModel.findOne({ username: login.trim(), email: { $exists: false } })
        : null;
    const usable = user && user.status === 'active' ? user : null;
    if (!(await this.verify(usable?.passwordHash ?? null, plainPassword)) || !usable) return null;

    if (!usable.passwordHash!.startsWith('$argon2id$') || argon2.needsRehash(usable.passwordHash!)) {
      usable.passwordHash = await this.hashPassword(plainPassword);
    }
    usable.lastSignInAt = new Date();
    await usable.save();
    return usable;
  }

  /** What the session keeps for a User. */
  sessionUser(user: AdminUserDocument | (AdminUser & { _id: Types.ObjectId })): SessionUser {
    return {
      id: String(user._id),
      email: user.email ?? null,
      name: user.name || null,
      v: user.sessionVersion ?? 0,
      ...(user.email ? {} : { needsEmail: true }),
    };
  }

  /** The signed-in User as stored now, or null if the session is no longer good. */
  async currentUser(s: SessionUser | undefined | null): Promise<CurrentUser | null> {
    if (!s?.id || !Types.ObjectId.isValid(s.id)) return null;
    const user = await this.adminUserModel
      .findById(s.id)
      .select('email name role access status sessionVersion totp.enabledAt')
      .lean<{ email?: string; name: string | null; role: Role; access: Access; status: string; sessionVersion?: number; totp?: { enabledAt?: Date } | null }>();
    if (!user || user.status !== 'active' || (user.sessionVersion ?? 0) !== s.v) return null;
    // Every session must have passed the authenticator step, so a User without one is signed out
    // (unless TWO_FACTOR_ENABLED=false, when the password alone signs in)
    if (this.config.twoFactorEnabled && !user.totp?.enabledAt) return null;
    return {
      id: s.id,
      email: user.email ?? null,
      name: user.name || null,
      v: s.v,
      role: user.role,
      access: normalizeAccess(user.access),
      ...(user.email ? {} : { needsEmail: true }),
    };
  }

  /**
   * Changes a User's password after checking the current one. Raises the
   * session version, which signs out their other sessions; returns it.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<number | null> {
    const user = await this.adminUserModel.findById(userId);
    if (!user || !(await this.verify(user.passwordHash, currentPassword))) return null;
    user.passwordHash = await this.hashPassword(newPassword);
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    await user.save();
    return user.sessionVersion;
  }

  /** Checks a User's password (for changes that need it). */
  async checkPassword(userId: string, password: string): Promise<boolean> {
    const user = await this.adminUserModel.findById(userId).select('passwordHash');
    return this.verify(user?.passwordHash ?? null, password);
  }

  findById(id: string): Promise<AdminUserDocument | null> {
    return Types.ObjectId.isValid(id) ? this.adminUserModel.findById(id).exec() : Promise.resolve(null);
  }

  async recoveryCodesLeft(id: string): Promise<number> {
    const user = await this.adminUserModel.findById(id).select('recoveryCodes').lean<{ recoveryCodes?: string[] }>();
    return user?.recoveryCodes?.length ?? 0;
  }
}
