import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ProvidersModule } from '../providers/providers.module';
import { DeliveryQueue } from './delivery-queue.service';
import { DeliveryWorker } from './delivery.worker';

@Module({
  imports: [IntegrationsModule, ProvidersModule],
  providers: [DeliveryQueue, DeliveryWorker],
  exports: [DeliveryQueue, DeliveryWorker],
})
export class QueueModule {}
