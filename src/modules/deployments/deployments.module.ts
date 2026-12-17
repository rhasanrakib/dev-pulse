import { Module } from '@nestjs/common';
import { ServicesModule } from '../services/services.module';
import { ProjectsModule } from '../projects/projects.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { DeploymentsService } from './deployments.service';
import { DeploymentLogService } from './deployment-log.service';
import { DeployQueue } from './deploy-queue.service';
import { DeploymentRunner } from './deployment-runner.service';
import { DeploymentWorker } from './deployment.worker';
import { DeploymentsController, ServiceDeployController } from './deployments.controller';
import { DeployHooksController } from './deploy-hooks.controller';

@Module({
  imports: [ServicesModule, ProjectsModule, NotificationsModule, AdminAuthModule],
  controllers: [DeploymentsController, ServiceDeployController, DeployHooksController],
  providers: [DeploymentsService, DeploymentLogService, DeployQueue, DeploymentRunner, DeploymentWorker],
  exports: [DeploymentsService, DeployQueue, DeploymentWorker],
})
export class DeploymentsModule {}
