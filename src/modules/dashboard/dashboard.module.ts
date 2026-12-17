import { Module } from '@nestjs/common';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { ProjectsModule } from '../projects/projects.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationTypesModule } from '../notification-types/notification-types.module';
import { RoutingModule } from '../routing/routing.module';
import { QueueModule } from '../queue/queue.module';
import { MessagesModule } from '../messages/messages.module';
import { DeploymentsModule } from '../deployments/deployments.module';
import { DashboardController } from './dashboard.controller';

@Module({
  imports: [
    AdminAuthModule,
    ProjectsModule,
    IntegrationsModule,
    NotificationTypesModule,
    RoutingModule,
    QueueModule,
    MessagesModule,
    DeploymentsModule,
  ],
  controllers: [DashboardController],
})
export class DashboardModule {}
