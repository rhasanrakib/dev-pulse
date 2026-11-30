import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from './config/config.module';
import { AppConfigService } from './config/app-config.service';
import { RedisModule } from './redis/redis.module';
import { CacheModule } from './cache/cache.module';
import { CommonModule } from './common/common.module';
import { HealthModule } from './health/health.module';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { SettingsModule } from './settings/settings.module';
import { ProjectsModule } from './projects/projects.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { NotificationTypesModule } from './notification-types/notification-types.module';

@Module({
  imports: [
    ConfigModule,
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        uri: config.mongodbUri,
      }),
    }),
    RedisModule,
    CacheModule,
    CommonModule,
    HealthModule,
    AdminAuthModule,
    DashboardModule,
    SettingsModule,
    ProjectsModule,
    IntegrationsModule,
    NotificationTypesModule,
  ],
})
export class AppModule {}
