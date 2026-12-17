import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ProvidersModule } from '../providers/providers.module';
import { AppSetting, AppSettingSchema } from './schemas/app-setting.schema';
import { UsersService } from './services/users.service';
import { AccountMailService } from './services/account-mail.service';
import { UsersController } from './users.controller';
import { AccountController } from './account.controller';
import { PublicAuthController } from './public-auth.controller';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: AppSetting.name, schema: AppSettingSchema }]),
    AdminAuthModule,
    IntegrationsModule,
    ProvidersModule,
  ],
  controllers: [UsersController, AccountController, PublicAuthController],
  providers: [UsersService, AccountMailService],
  exports: [UsersService, AccountMailService],
})
export class UsersModule {}
