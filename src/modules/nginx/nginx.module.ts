import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ProjectsModule } from '../projects/projects.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { NginxSite, NginxSiteSchema } from './schemas/nginx-site.schema';
import { Certificate, CertificateSchema } from './schemas/certificate.schema';
import { NginxService } from './nginx.service';
import { NginxOpsService } from './nginx-ops.service';
import { NginxController } from './nginx.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NginxSite.name, schema: NginxSiteSchema },
      { name: Certificate.name, schema: CertificateSchema },
    ]),
    ProjectsModule,
    AdminAuthModule,
  ],
  controllers: [NginxController],
  providers: [NginxService, NginxOpsService],
  exports: [NginxService],
})
export class NginxModule {}
