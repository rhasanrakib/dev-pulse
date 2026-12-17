import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SshKey, SshKeySchema } from './schemas/ssh-key.schema';
import { SshService } from './ssh.service';
import { SshKeysService } from './ssh-keys.service';
import { SshKeysController } from './ssh-keys.controller';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';

@Module({
  imports: [MongooseModule.forFeature([{ name: SshKey.name, schema: SshKeySchema }]), AdminAuthModule],
  controllers: [SshKeysController],
  providers: [SshService, SshKeysService],
  exports: [SshService, SshKeysService],
})
export class SshModule {}
