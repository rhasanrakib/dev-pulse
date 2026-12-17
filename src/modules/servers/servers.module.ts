import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Server, ServerSchema } from './schemas/server.schema';
import { ServersService } from './servers.service';
import { ServersController } from './servers.controller';
import { SshModule } from '../ssh/ssh.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';

@Module({
  imports: [MongooseModule.forFeature([{ name: Server.name, schema: ServerSchema }]), SshModule, AdminAuthModule],
  controllers: [ServersController],
  providers: [ServersService],
  exports: [ServersService, SshModule],
})
export class ServersModule {}
