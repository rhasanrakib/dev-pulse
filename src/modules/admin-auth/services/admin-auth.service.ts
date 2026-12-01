import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as argon2 from 'argon2';
import { AdminUser, AdminUserDocument } from '../schemas/admin-user.schema';

@Injectable()
export class AdminAuthService {
  constructor(
    @InjectModel(AdminUser.name)
    private readonly adminUserModel: Model<AdminUserDocument>,
  ) {}

  async validateUser(
    username: string,
    plainPassword: string,
  ): Promise<AdminUserDocument | null> {
    const user = await this.adminUserModel.findOne({ username });
    if (!user) {
      return null;
    }

    const matches = await argon2.verify(user.passwordHash, plainPassword);
    if (!matches) {
      return null;
    }

    return user;
  }

  async changePassword(
    username: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<boolean> {
    const user = await this.validateUser(username, currentPassword);
    if (!user) {
      return false;
    }

    user.passwordHash = await argon2.hash(newPassword);
    await user.save();
    return true;
  }
}
