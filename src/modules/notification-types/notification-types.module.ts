import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  NotificationType,
  NotificationTypeSchema,
} from './schemas/notification-type.schema';
import { NotificationTypesService } from './notification-types.service';
import { NotificationTypesApiController } from './notification-types-api.controller';
import { NotificationTypesAdminController } from './notification-types-admin.controller';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { ProjectsModule } from '../projects/projects.module';
import { CacheModule } from '../cache/cache.module';
import { RouteStoreModule } from '../routing/route-store.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NotificationType.name, schema: NotificationTypeSchema },
    ]),
    AdminAuthModule,
    forwardRef(() => ProjectsModule),
    CacheModule,
    RouteStoreModule,
  ],
  controllers: [
    NotificationTypesApiController,
    NotificationTypesAdminController,
  ],
  providers: [NotificationTypesService],
  exports: [NotificationTypesService, MongooseModule],
})
export class NotificationTypesModule {}
