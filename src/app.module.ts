import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from './config/config.module';
import { AppConfigService } from './config/app-config.service';
import { RedisModule } from './redis/redis.module';
import { HealthModule } from './health/health.module';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { DashboardModule } from './dashboard/dashboard.module';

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
    HealthModule,
    AdminAuthModule,
    DashboardModule,
  ],
})
export class AppModule {}
