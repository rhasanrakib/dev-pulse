import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  NotificationRoute,
  NotificationRouteSchema,
} from './schemas/notification-route.schema';
import { RouteStore } from './route-store.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NotificationRoute.name, schema: NotificationRouteSchema },
    ]),
  ],
  providers: [RouteStore],
  exports: [RouteStore],
})
export class RouteStoreModule {}
