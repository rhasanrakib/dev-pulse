import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { NotificationTypesModule } from '../notification-types/notification-types.module';
import { RoutingModule } from '../routing/routing.module';
import { QueueModule } from '../queue/queue.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { RedisAvailableGuard } from './redis-available.guard';

@Module({
  imports: [ProjectsModule, NotificationTypesModule, RoutingModule, QueueModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, RedisAvailableGuard],
  exports: [NotificationsService],
})
export class NotificationsModule {}
