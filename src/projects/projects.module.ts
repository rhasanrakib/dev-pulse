import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Project, ProjectSchema } from './schemas/project.schema';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import { ProjectsApiController } from './projects-api.controller';
import { ProjectApiKeyGuard } from './guards/project-api-key.guard';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { NotificationTypesModule } from '../notification-types/notification-types.module';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Project.name, schema: ProjectSchema }]),
    AdminAuthModule,
    forwardRef(() => NotificationTypesModule),
  ],
  controllers: [ProjectsController, ProjectsApiController],
  providers: [ProjectsService, ProjectApiKeyGuard],
  exports: [ProjectsService, ProjectApiKeyGuard, MongooseModule],
})
export class ProjectsModule {}
