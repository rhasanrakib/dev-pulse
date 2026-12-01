import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as argon2 from 'argon2';
import { AdminUser, AdminUserDocument } from '../schemas/admin-user.schema';
import { AppConfigService } from '../../config/app-config.service';

@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminBootstrapService.name);

  constructor(
    @InjectModel(AdminUser.name)
    private readonly adminUserModel: Model<AdminUserDocument>,
    private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    await this.bootstrapAdminIfNeeded();
  }

  async bootstrapAdminIfNeeded(): Promise<boolean> {
    const count = await this.adminUserModel.countDocuments();
    if (count > 0) {
      return false;
    }

    const passwordHash = await argon2.hash(this.config.adminBootstrapPassword);
    await this.adminUserModel.create({
      username: this.config.adminBootstrapUsername,
      passwordHash,
    });

    this.logger.log(
      `Bootstrapped initial admin account: ${this.config.adminBootstrapUsername}`,
    );
    return true;
  }
}
