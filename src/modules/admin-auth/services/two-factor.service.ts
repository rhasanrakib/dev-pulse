import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import QRCode from 'qrcode';
import { AdminUser, AdminUserDocument } from '../schemas/admin-user.schema';
import { AppConfigService } from '../../config/app-config.service';
import { decryptSecret, encryptSecret } from '../../../common/methods/crypto.util';
import {
  groupSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  otpauthUri,
  verifyTotp,
} from '../../../common/methods/totp';
import type { AuthenticatorSetupView } from '../interfaces/two-factor.interface';

/**
 * The authenticator app every User must have: setting it up, checking its
 * codes, recovery codes, and resetting it when a phone is lost. With
 * TWO_FACTOR_ENABLED=false nobody is asked for it (see `enabled`).
 */
@Injectable()
export class TwoFactorService implements OnModuleInit {
  private readonly logger = new Logger(TwoFactorService.name);

  constructor(
    @InjectModel(AdminUser.name) private readonly users: Model<AdminUserDocument>,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('TWO_FACTOR_ENABLED=false: signing in needs only a password. Turn it back on for production.');
    }
  }

  /** Whether signing in needs an authenticator code (TWO_FACTOR_ENABLED). */
  get enabled(): boolean {
    return this.config.twoFactorEnabled;
  }

  /** A new secret, encrypted, to keep in the session until it is confirmed. */
  newSetup(): string {
    return encryptSecret(newTotpSecret(), this.config.encryptionKey);
  }

  async setupView(secretEncrypted: string, account: string): Promise<AuthenticatorSetupView> {
    const secret = decryptSecret(secretEncrypted, this.config.encryptionKey, 'the authenticator setup secret');
    const qrSvg = await QRCode.toString(otpauthUri(secret, account), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { qrSvg, secret: groupSecret(secret) };
  }

  /**
   * Turns the authenticator on once the User typed a code from it. Replaces
   * any older one. Returns the new recovery codes, shown once.
   */
  async enable(userId: string, secretEncrypted: string, code: unknown): Promise<string[]> {
    const secret = decryptSecret(secretEncrypted, this.config.encryptionKey, 'the authenticator setup secret');
    const step = verifyTotp(secret, code);
    if (step === null) throw new BadRequestException("That code doesn't match. Check the time on your phone and try the newest code.");
    const codes = newRecoveryCodes();
    await this.users.updateOne(
      { _id: new Types.ObjectId(userId) },
      {
        $set: {
          totp: { secretEncrypted: encryptSecret(secret, this.config.encryptionKey), enabledAt: new Date(), lastStep: step },
          recoveryCodes: codes.map(hashRecoveryCode),
        },
      },
    );
    return codes;
  }

  /**
   * Checks a code from the app, or a recovery code (used up). Each app code
   * works once: the step is recorded atomically, so two requests with the
   * same code can't both pass.
   */
  async verify(userId: string, code: unknown): Promise<'app' | 'recovery' | null> {
    const id = new Types.ObjectId(userId);
    if (looksLikeRecoveryCode(code)) {
      const hash = hashRecoveryCode(code as string);
      const res = await this.users.updateOne({ _id: id, recoveryCodes: hash }, { $pull: { recoveryCodes: hash } });
      return res.modifiedCount === 1 ? 'recovery' : null;
    }
    const user = await this.users.findById(id).select('totp').lean<{ totp: { secretEncrypted: string; lastStep?: number } | null }>();
    if (!user?.totp) return null;
    let secret: string;
    try {
      secret = decryptSecret(user.totp.secretEncrypted, this.config.encryptionKey);
    } catch {
      return null;
    }
    const step = verifyTotp(secret, code, Date.now(), user.totp.lastStep ?? -1);
    if (step === null) return null;
    const res = await this.users.updateOne(
      { _id: id, $or: [{ 'totp.lastStep': { $lt: step } }, { 'totp.lastStep': { $exists: false } }] },
      { $set: { 'totp.lastStep': step } },
    );
    return res.modifiedCount === 1 ? 'app' : null;
  }

  /** New recovery codes; the old ones stop working. */
  async renewRecoveryCodes(userId: string): Promise<string[]> {
    const codes = newRecoveryCodes();
    await this.users.updateOne({ _id: new Types.ObjectId(userId) }, { $set: { recoveryCodes: codes.map(hashRecoveryCode) } });
    return codes;
  }

  /** Removes the authenticator and signs the User out; they set up a new one at sign-in. */
  async reset(userId: string): Promise<void> {
    await this.users.updateOne(
      { _id: new Types.ObjectId(userId) },
      { $set: { totp: null, recoveryCodes: [] }, $inc: { sessionVersion: 1 } },
    );
  }
}
