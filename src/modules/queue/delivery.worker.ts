import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import { AppConfigService } from '../config/app-config.service';
import {
  IntegrationsService,
  isAssignedToProject,
} from '../integrations/integrations.service';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { DELIVERY_QUEUE_NAME } from './queue.constants';
import { deliveryBackoff, RateLimitedDeliveryError } from './delivery-backoff';
import type { DeliveryJobData } from './interfaces/delivery-job-data.interface';
import type { DeliveryResult } from './interfaces/delivery-result.interface';

/**
 * In-process BullMQ worker. Before every attempt (including retries) it
 * re-reads only the target Integration, so disabling, deleting, or rotating
 * its webhook takes effect for in-flight Deliveries. Never logs Notification
 * content or webhook URLs.
 */
@Injectable()
export class DeliveryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryWorker.name);
  private _worker?: Worker<DeliveryJobData, DeliveryResult>;

  constructor(
    private readonly config: AppConfigService,
    private readonly integrations: IntegrationsService,
    private readonly providers: ProviderRegistry,
  ) {}

  get worker(): Worker<DeliveryJobData, DeliveryResult> {
    if (!this._worker) throw new Error('Delivery worker not started');
    return this._worker;
  }

  onApplicationBootstrap() {
    this._worker = new Worker<DeliveryJobData, DeliveryResult>(
      DELIVERY_QUEUE_NAME,
      (job) => this.process(job),
      {
        prefix: this.config.redisBullPrefix,
        concurrency: this.config.queueConcurrency,
        connection: {
          host: this.config.redisHost,
          port: this.config.redisPort,
          password: this.config.redisPassword || undefined,
          db: this.config.redisDb,
          maxRetriesPerRequest: null,
        },
        settings: { backoffStrategy: deliveryBackoff },
      },
    );

    this._worker.on('failed', (job, err) => {
      if (!job) return;
      const final =
        err instanceof UnrecoverableError ||
        job.attemptsMade >= (job.opts.attempts ?? 1);
      this.logger.warn(
        `Delivery ${job.id} to integration ${job.data.integrationId} ${final ? 'failed permanently' : 'will retry'} (attempt ${job.attemptsMade}): ${err.message}`,
      );
    });
    this._worker.on('error', (err) =>
      this.logger.error(`Delivery worker error: ${err.message}`),
    );
  }

  /** Graceful shutdown: stop fetching and wait for active Deliveries. */
  async onModuleDestroy() {
    await this._worker?.close();
  }

  async process(job: Job<DeliveryJobData>): Promise<DeliveryResult> {
    const { projectId, integrationId, notification, discordBot } = job.data;

    const integration = await this.integrations.findByIdCached(integrationId);
    if (!integration) {
      return { dropped: 'integration-missing' };
    }
    if (!integration.enabled) {
      return { dropped: 'integration-disabled' };
    }
    if (!isAssignedToProject(integration, projectId)) {
      return { dropped: 'integration-unassigned' };
    }

    let webhookUrl: string;
    try {
      webhookUrl = this.integrations.decryptWebhookUrl(integration);
    } catch {
      throw new UnrecoverableError('Integration credentials could not be decrypted');
    }

    const result = await this.providers
      .get(integration.provider)
      .send(
        webhookUrl,
        notification,
        integration.provider === 'discord' && discordBot
          ? { ...integration.config, ...discordBot }
          : integration.config,
      );

    switch (result.outcome) {
      case 'success':
        return { delivered: true, statusCode: result.statusCode };
      case 'permanent':
        throw new UnrecoverableError(result.error);
      case 'rate_limited':
        throw new RateLimitedDeliveryError(
          (result.retryAfterSeconds ?? 1) * 1000,
          result.error ?? 'Rate limited',
        );
      case 'transient':
      default:
        throw new Error(result.error ?? 'Transient provider error');
    }
  }
}
