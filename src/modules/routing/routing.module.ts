import { Module } from '@nestjs/common';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationTypesModule } from '../notification-types/notification-types.module';
import { ProjectsModule } from '../projects/projects.module';
import { RouteStoreModule } from './route-store.module';
import { RoutingController } from './routing.controller';
import { RoutingService } from './routing.service';

@Module({
  imports: [
    AdminAuthModule,
    RouteStoreModule,
    ProjectsModule,
    NotificationTypesModule,
    IntegrationsModule,
  ],
  controllers: [RoutingController],
  providers: [RoutingService],
  exports: [RoutingService],
})
export class RoutingModule {}
