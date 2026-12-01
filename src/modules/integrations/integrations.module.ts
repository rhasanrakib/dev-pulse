import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Integration,
  IntegrationSchema,
} from './schemas/integration.schema';
import { IntegrationsService } from './integrations.service';
import { IntegrationsController } from './integrations.controller';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { CacheModule } from '../cache/cache.module';
import { ProvidersModule } from '../providers/providers.module';
import { RouteStoreModule } from '../routing/route-store.module';
import { ProjectsModule } from '../projects/projects.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Integration.name, schema: IntegrationSchema },
    ]),
    AdminAuthModule,
    CacheModule,
    ProvidersModule,
    RouteStoreModule,
    ProjectsModule,
  ],
  controllers: [IntegrationsController],
  providers: [IntegrationsService],
  exports: [IntegrationsService, MongooseModule],
})
export class IntegrationsModule {}
