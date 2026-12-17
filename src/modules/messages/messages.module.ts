import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Message, MessageSchema } from './schemas/message.schema';
import { MessagesService } from './messages.service';
import { MessageQueue } from './message-queue.service';
import { MessageWorker } from './message.worker';
import { MessagesApiController } from './messages-api.controller';
import { MessagesController } from './messages.controller';
import { ProjectsModule } from '../projects/projects.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { RedisAvailableGuard } from '../notifications/redis-available.guard';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Message.name, schema: MessageSchema }]),
    ProjectsModule,
    IntegrationsModule,
    ProvidersModule,
    AdminAuthModule,
  ],
  controllers: [MessagesApiController, MessagesController],
  providers: [MessagesService, MessageQueue, MessageWorker, RedisAvailableGuard],
  exports: [MessagesService, MessageQueue, MessageWorker],
})
export class MessagesModule {}
