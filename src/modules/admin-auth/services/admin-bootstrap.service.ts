import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AdminUser, AdminUserDocument } from '../schemas/admin-user.schema';
import { AppConfigService } from '../../config/app-config.service';
import { ROLE_PRESETS } from '../../../common/constants/access.constants';
import { normalizeEmail } from '../../../common/methods/auth-token';
import { AdminAuthService } from './admin-auth.service';

/**
 * On startup: creates the first Owner when there are no Users, and brings
 * accounts from before emails and permissions up to date.
 */
@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminBootstrapService.name);

  constructor(
    @InjectModel(AdminUser.name)
    private readonly adminUserModel: Model<AdminUserDocument>,
    private readonly config: AppConfigService,
    private readonly auth: AdminAuthService,
  ) {}

  async onApplicationBootstrap() {
    // The old unique username index counted every account without one as a duplicate
    await this.adminUserModel.syncIndexes();
    await this.migrateLegacyUsers();
    await this.bootstrapAdminIfNeeded();
  }

  async bootstrapAdminIfNeeded(): Promise<boolean> {
    const count = await this.adminUserModel.countDocuments();
    if (count > 0) {
      return false;
    }

    const email = normalizeEmail(this.config.adminBootstrapEmail);
    if (!email) {
      throw new Error('Set ADMIN_BOOTSTRAP_EMAIL to a valid email: it is the first Owner, and there are no Users yet');
    }
    await this.adminUserModel.create({
      email,
      passwordHash: await this.auth.hashPassword(this.config.adminBootstrapPassword),
      role: 'owner',
      access: ROLE_PRESETS.owner,
      status: 'active',
    });

    this.logger.log('Created the first Owner from ADMIN_BOOTSTRAP_EMAIL');
    return true;
  }

  /**
   * Accounts from before Users had emails and permissions were full admins:
   * they become Owners. One whose username is an email, or that matches
   * ADMIN_BOOTSTRAP_USERNAME while ADMIN_BOOTSTRAP_EMAIL is set, gets that
   * email. Others sign in once with their username and add an email.
   */
  async migrateLegacyUsers(): Promise<number> {
    const raw = this.adminUserModel.collection;
    const promoted = await raw.updateMany(
      { role: { $exists: false } },
      { $set: { role: 'owner', access: { ...ROLE_PRESETS.owner }, status: 'active', sessionVersion: 0 } },
    );
    let changed = promoted.modifiedCount;
    const noEmail = await raw.find({ email: { $exists: false }, username: { $type: 'string' } }).project({ username: 1 }).toArray();
    for (const user of noEmail) {
      const username = String(user.username);
      const email =
        normalizeEmail(username) ??
        (username === this.config.adminBootstrapUsername ? normalizeEmail(this.config.adminBootstrapEmail) : null);
      if (!email || (await raw.findOne({ email }, { projection: { _id: 1 } }))) continue;
      await raw.updateOne({ _id: user._id }, { $set: { email }, $unset: { username: '' } });
      changed++;
    }
    if (changed) this.logger.log(`Updated ${changed} account(s) from before emails and permissions`);
    return changed;
  }
}
