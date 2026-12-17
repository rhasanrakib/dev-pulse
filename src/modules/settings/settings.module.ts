import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { CacheModule } from '../cache/cache.module';
import { UsersModule } from '../users/users.module';
import { IntegrationsModule } from '../integrations/integrations.module';

@Module({
  imports: [AdminAuthModule, CacheModule, UsersModule, IntegrationsModule],
  controllers: [SettingsController],
})
export class SettingsModule {}
