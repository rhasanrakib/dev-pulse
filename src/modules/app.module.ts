import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from './config/config.module';
import { AppConfigService } from './config/app-config.service';
import { RedisModule } from './redis/redis.module';
import { CacheModule } from './cache/cache.module';
import { SharedModule } from './shared/shared.module';
import { HealthModule } from './health/health.module';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { SettingsModule } from './settings/settings.module';
import { ProjectsModule } from './projects/projects.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { NotificationTypesModule } from './notification-types/notification-types.module';
import { RoutingModule } from './routing/routing.module';
import { QueueModule } from './queue/queue.module';
import { NotificationsModule } from './notifications/notifications.module';
import { MessagesModule } from './messages/messages.module';
import { SshModule } from './ssh/ssh.module';
import { ServersModule } from './servers/servers.module';
import { DeploymentsModule } from './deployments/deployments.module';
import { NginxModule } from './nginx/nginx.module';
import { DnsModule } from './dns/dns.module';
import { UsersModule } from './users/users.module';
import { TerminalModule } from './terminal/terminal.module';
import { AuditModule } from './audit/audit.module';
import { WireguardModule } from './wireguard/wireguard.module';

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
    SharedModule,
    HealthModule,
    AdminAuthModule,
    DashboardModule,
    SettingsModule,
    ProjectsModule,
    IntegrationsModule,
    NotificationTypesModule,
    RoutingModule,
    QueueModule,
    NotificationsModule,
    MessagesModule,
    SshModule,
    ServersModule,
    DeploymentsModule,
    NginxModule,
    DnsModule,
    UsersModule,
    TerminalModule,
    AuditModule,
    WireguardModule,
  ],
})
export class AppModule {}
