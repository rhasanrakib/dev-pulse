import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { CacheModule } from '../cache/cache.module';

@Module({
  imports: [AdminAuthModule, CacheModule],
  controllers: [SettingsController],
})
export class SettingsModule {}
