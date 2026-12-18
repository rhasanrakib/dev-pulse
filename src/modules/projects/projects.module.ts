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
import { Deployment, DeploymentSchema } from '../deployments/schemas/deployment.schema';
import { ServersModule } from '../servers/servers.module';
import { DnsModule } from '../dns/dns.module';
import { ProjectAppsService } from './project-apps.service';
import { ProjectAppPageService } from './project-app-page.service';
import { ProjectAppController, LegacyServicesController } from './project-app.controller';
import { ServicesMigration } from './services-migration.service';
import { ProjectTag, ProjectTagSchema } from './schemas/project-tag.schema';
import { ProjectTagsService } from './project-tags.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Project.name, schema: ProjectSchema },
      { name: NotificationType.name, schema: NotificationTypeSchema },
      { name: Integration.name, schema: IntegrationSchema },
      { name: Message.name, schema: MessageSchema },
      { name: Deployment.name, schema: DeploymentSchema },
      { name: ProjectTag.name, schema: ProjectTagSchema },
    ]),
    AdminAuthModule,
    RouteStoreModule,
    ServersModule,
    DnsModule,
    forwardRef(() => NotificationTypesModule),
  ],
  controllers: [ProjectsController, ProjectAppController, LegacyServicesController, ProjectsApiController],
  providers: [ProjectsService, ProjectApiKeyGuard, ProjectAppsService, ProjectAppPageService, ServicesMigration, ProjectTagsService],
  exports: [ProjectsService, ProjectApiKeyGuard, ProjectAppsService, MongooseModule, ServersModule],
})
export class ProjectsModule {}
