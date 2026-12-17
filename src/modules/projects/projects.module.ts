import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Project, ProjectSchema } from './schemas/project.schema';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import { ProjectsApiController } from './projects-api.controller';
import { ProjectApiKeyGuard } from './guards/project-api-key.guard';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { NotificationTypesModule } from '../notification-types/notification-types.module';
import {
  NotificationType,
  NotificationTypeSchema,
} from '../notification-types/schemas/notification-type.schema';
import {
  Integration,
  IntegrationSchema,
} from '../integrations/schemas/integration.schema';
import { RouteStoreModule } from '../routing/route-store.module';
import { Message, MessageSchema } from '../messages/schemas/message.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Project.name, schema: ProjectSchema },
      { name: NotificationType.name, schema: NotificationTypeSchema },
      { name: Integration.name, schema: IntegrationSchema },
      { name: Message.name, schema: MessageSchema },
    ]),
    AdminAuthModule,
    RouteStoreModule,
    forwardRef(() => NotificationTypesModule),
  ],
  controllers: [ProjectsController, ProjectsApiController],
  providers: [ProjectsService, ProjectApiKeyGuard],
  exports: [ProjectsService, ProjectApiKeyGuard, MongooseModule],
})
export class ProjectsModule {}
