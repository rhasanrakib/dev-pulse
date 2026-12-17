import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { ServersModule } from '../servers/servers.module';
import { CloudflareToken, CloudflareTokenSchema } from './schemas/cloudflare-token.schema';
import { CloudflareClient } from './cloudflare.client';
import { DnsService } from './dns.service';
import { DnsController } from './dns.controller';

@Module({
  imports: [MongooseModule.forFeature([{ name: CloudflareToken.name, schema: CloudflareTokenSchema }]), ServersModule, AdminAuthModule],
  controllers: [DnsController],
  providers: [CloudflareClient, DnsService],
  exports: [DnsService],
})
export class DnsModule {}
