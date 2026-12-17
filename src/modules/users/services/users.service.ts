import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AdminUser, AdminUserDocument } from '../../admin-auth/schemas/admin-user.schema';
import { AdminAuthService } from '../../admin-auth/services/admin-auth.service';
import { RedisService } from '../../redis/redis.service';
import type { CurrentUser } from '../../admin-auth/interfaces/admin-user.interface';
import {
  grantViolation,
  isRole,
  normalizeAccess,
  ROLE_PRESETS,
  roleFor,
  type Access,
  type Role,
} from '../../../common/methods/access';
import { hashToken, isTokenShape, newToken, normalizeEmail } from '../../../common/methods/auth-token';
import { passwordProblem } from '../../../common/methods/password-policy';

export const INVITE_DAYS = 7;
export const RESET_MINUTES = 60;

const resetKey = (hash: string) => `devrelay:auth:reset:${hash}`;
const resetUserKey = (id: string) => `devrelay:auth:reset-user:${id}`;

export interface UserInput {
  email?: unknown;
  name?: unknown;
  role?: unknown;
  access?: unknown;
}

export interface CleanUserInput {
  email: string;
  name: string | null;
  role: Role;
  access: Access;
}

/** Who did something, for messages and audit text. */
export const actorName = (u: { name?: string | null; email?: string | null }) => u.name || u.email || 'admin';

/**
 * Users of the admin panel: invitations, permissions, removal and password
 * resets. Link tokens are kept only as hashes: invitation tokens on the
 * User, reset tokens in Redis with an expiry.
 */
@Injectable()
export class UsersService {
  constructor(
    @InjectModel(AdminUser.name) private readonly users: Model<AdminUserDocument>,
    private readonly auth: AdminAuthService,
    private readonly redis: RedisService,
  ) {}

  list(): Promise<AdminUserDocument[]> {
    return this.users.find().sort({ status: 1, createdAt: 1 }).exec();
  }

  async get(id: string): Promise<AdminUserDocument> {
    const user = Types.ObjectId.isValid(id) ? await this.users.findById(id) : null;
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  private ownerCount(): Promise<number> {
    return this.users.countDocuments({ role: 'owner', status: 'active' });
  }

  /** Checks a form; the role comes from the access unless it matches the preset asked for. */
  clean(input: UserInput, { needEmail = true } = {}): CleanUserInput {
    const email = normalizeEmail(input.email);
    if (needEmail && !email) throw new BadRequestException('Enter a valid email address');
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) || null : null;
    const requested = isRole(input.role) ? input.role : 'custom';
    const access =
      requested === 'owner' ? { ...ROLE_PRESETS.owner } : normalizeAccess(input.access);
    return { email: email ?? '', name, role: roleFor(access, requested), access };
  }

  private checkGrant(actor: CurrentUser, role: Role, access: Access) {
    const problem = grantViolation(actor, role, access);
    if (problem) throw new ForbiddenException(problem);
  }

  /** Invites someone; returns the User and the one-time link token. */
  async invite(actor: CurrentUser, input: UserInput): Promise<{ user: AdminUserDocument; token: string }> {
    const data = this.clean(input);
    this.checkGrant(actor, data.role, data.access);
    if (await this.users.exists({ email: data.email })) {
      throw new ConflictException('Someone with that email is already a User or invited');
    }
    const { token, hash } = newToken();
    const user = await this.users.create({
      ...data,
      status: 'invited',
      passwordHash: null,
      invite: { tokenHash: hash, expiresAt: new Date(Date.now() + INVITE_DAYS * 86400_000), invitedBy: actorName(actor) },
    });
    return { user, token };
  }

  /** A new invitation link; the old one stops working. */
  async renewInvite(actor: CurrentUser, id: string): Promise<{ user: AdminUserDocument; token: string }> {
    const user = await this.get(id);
    if (user.status !== 'invited') throw new BadRequestException('That User has already accepted the invitation');
    this.checkGrant(actor, user.role, normalizeAccess(user.access));
    const { token, hash } = newToken();
    user.invite = { tokenHash: hash, expiresAt: new Date(Date.now() + INVITE_DAYS * 86400_000), invitedBy: actorName(actor) };
    await user.save();
    return { user, token };
  }

  async update(actor: CurrentUser, id: string, input: UserInput): Promise<AdminUserDocument> {
    const user = await this.get(id);
    const isOwner = user.role === 'owner';
    if (isOwner && actor.role !== 'owner') throw new ForbiddenException('Only an Owner can change an Owner');
    if (String(user._id) === actor.id && actor.role !== 'owner') {
      throw new ForbiddenException("You can't change your own access");
    }
    const data = this.clean(input, { needEmail: false });
    this.checkGrant(actor, data.role, data.access);
    if (String(user._id) === actor.id && data.role !== user.role && actor.role === 'owner') {
      if ((await this.ownerCount()) <= 1) throw new BadRequestException("You're the only Owner: make someone else an Owner first");
    } else if (isOwner && data.role !== 'owner' && user.status === 'active' && (await this.ownerCount()) <= 1) {
      throw new BadRequestException('Dev Pulse needs at least one Owner');
    }
    if (data.email && data.email !== user.email) {
      if (actor.role !== 'owner') throw new ForbiddenException("Only an Owner can change someone's email");
      if (await this.users.exists({ email: data.email, _id: { $ne: user._id } })) {
        throw new ConflictException('Someone else already uses that email');
      }
      user.email = data.email;
      user.username = undefined;
      // Old reset links went to the old address
      await this.dropReset(String(user._id));
    }
    user.name = data.name;
    user.role = data.role;
    user.access = data.access;
    await user.save();
    return user;
  }

  async remove(actor: CurrentUser, id: string): Promise<AdminUserDocument> {
    const user = await this.get(id);
    if (String(user._id) === actor.id) throw new BadRequestException("You can't remove yourself");
    if (user.role === 'owner' && actor.role !== 'owner') throw new ForbiddenException('Only an Owner can remove an Owner');
    if (user.role === 'owner' && user.status === 'active' && (await this.ownerCount()) <= 1) {
      throw new BadRequestException('Dev Pulse needs at least one Owner');
    }
    await this.dropReset(String(user._id));
    await user.deleteOne();
    return user;
  }

  /** Checks who may reset someone's authenticator; returns the User. */
  async checkAuthenticatorReset(actor: CurrentUser, id: string): Promise<AdminUserDocument> {
    const user = await this.get(id);
    if (String(user._id) === actor.id) throw new BadRequestException('Change your own authenticator under Account');
    if (user.role === 'owner' && actor.role !== 'owner') throw new ForbiddenException("Only an Owner can reset an Owner's authenticator");
    if (!user.totp) throw new BadRequestException("They haven't set up an authenticator yet");
    return user;
  }

  /** The invited User a link belongs to, if it is still good. */
  async findInvite(token: unknown): Promise<AdminUserDocument | null> {
    if (!isTokenShape(token)) return null;
    const user = await this.users.findOne({ 'invite.tokenHash': hashToken(token), status: 'invited' });
    if (!user?.invite || user.invite.expiresAt.getTime() < Date.now()) return null;
    return user;
  }

  async acceptInvite(token: unknown, name: unknown, password: string): Promise<AdminUserDocument> {
    const user = await this.findInvite(token);
    if (!user) throw new BadRequestException('This invitation link has expired or was already used');
    const problem = passwordProblem(password, user.email);
    if (problem) throw new BadRequestException(problem);
    if (typeof name === 'string' && name.trim()) user.name = name.trim().slice(0, 80);
    user.passwordHash = await this.auth.hashPassword(password);
    user.status = 'active';
    user.invite = null;
    user.lastSignInAt = new Date();
    await user.save();
    return user;
  }

  /** A reset link token for an active User; any older one stops working. */
  async startReset(user: AdminUserDocument): Promise<string> {
    if (user.status !== 'active' || !user.email) throw new BadRequestException("That User hasn't accepted the invitation yet");
    const { token, hash } = newToken();
    const client = this.redis.getClient();
    const id = String(user._id);
    const old = await client.get(resetUserKey(id));
    const multi = client.multi();
    if (old) multi.del(resetKey(old));
    multi.set(resetKey(hash), id, 'EX', RESET_MINUTES * 60);
    multi.set(resetUserKey(id), hash, 'EX', RESET_MINUTES * 60);
    await multi.exec();
    return token;
  }

  private async dropReset(id: string) {
    const client = this.redis.getClient();
    const old = await client.get(resetUserKey(id));
    if (old) await client.del(resetKey(old), resetUserKey(id));
  }

  /** The active User with this email, for "Forgot password". */
  findActiveByEmail(email: string): Promise<AdminUserDocument | null> {
    return this.users.findOne({ email, status: 'active' }).exec();
  }

  /** The User a reset link belongs to, without using it up. */
  async findReset(token: unknown): Promise<AdminUserDocument | null> {
    if (!isTokenShape(token)) return null;
    const id = await this.redis.getClient().get(resetKey(hashToken(token)));
    if (!id || !Types.ObjectId.isValid(id)) return null;
    const user = await this.users.findById(id);
    return user && user.status === 'active' ? user : null;
  }

  /** Sets a new password from a reset link, used up here; signs out every session. */
  async completeReset(token: unknown, password: string): Promise<AdminUserDocument> {
    const user = await this.findReset(token);
    if (!user) throw new BadRequestException('This reset link has expired or was already used');
    const problem = passwordProblem(password, user.email);
    if (problem) throw new BadRequestException(problem);
    // Used up first, so the same link can't set a password twice
    const used = await this.redis.getClient().getdel(resetKey(hashToken(token as string)));
    if (!used) throw new BadRequestException('This reset link has expired or was already used');
    await this.redis.getClient().del(resetUserKey(String(user._id)));
    user.passwordHash = await this.auth.hashPassword(password);
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    await user.save();
    return user;
  }

  // Account (the signed-in User's own changes)

  async setName(userId: string, name: unknown): Promise<void> {
    const value = typeof name === 'string' ? name.trim().slice(0, 80) || null : null;
    await this.users.updateOne({ _id: userId }, { $set: { name: value } });
  }

  /** Changes the signed-in User's email after checking their password. */
  async changeEmail(userId: string, email: unknown, password: string): Promise<string> {
    const clean = normalizeEmail(email);
    if (!clean) throw new BadRequestException('Enter a valid email address');
    if (!(await this.auth.checkPassword(userId, password))) throw new BadRequestException('Your current password is wrong');
    if (await this.users.exists({ email: clean, _id: { $ne: new Types.ObjectId(userId) } })) {
      throw new ConflictException('Someone else already uses that email');
    }
    await this.users.updateOne({ _id: userId }, { $set: { email: clean }, $unset: { username: '' } });
    await this.dropReset(userId);
    return clean;
  }

  /** Signs out every other session; returns the new version for this one. */
  async signOutOthers(userId: string): Promise<number> {
    const user = await this.users.findByIdAndUpdate(userId, { $inc: { sessionVersion: 1 } }, { returnDocument: 'after' });
    if (!user) throw new NotFoundException('User not found');
    return user.sessionVersion;
  }
}
