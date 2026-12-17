import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Service, ServiceSchema } from './schemas/service.schema';
import { Deployment, DeploymentSchema } from '../deployments/schemas/deployment.schema';
import { ServicesService } from './services.service';
import { ServicesController } from './services.controller';
import { ProjectsModule } from '../projects/projects.module';
import { ServersModule } from '../servers/servers.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { DnsModule } from '../dns/dns.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Service.name, schema: ServiceSchema },
      { name: Deployment.name, schema: DeploymentSchema },
    ]),
    ProjectsModule,
    ServersModule,
    AdminAuthModule,
    DnsModule,
  ],
  controllers: [ServicesController],
  providers: [ServicesService],
  exports: [ServicesService, MongooseModule, ServersModule],
})
export class ServicesModule {}
