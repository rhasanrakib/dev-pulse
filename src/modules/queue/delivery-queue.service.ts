import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { BULLMQ_PRIORITY, DELIVERY_ATTEMPTS, DELIVERY_BACKOFF_BASE_MS, DELIVERY_BACKOFF_TYPE, DELIVERY_JOB_NAME, DELIVERY_QUEUE_NAME } from '../../common/constants/queue.constants';
import type { DeliveryJobData } from './interfaces/delivery-job-data.interface';
import type { QueueStatus } from './interfaces/queue-status.interface';

/**
 * Producer side of the Delivery queue. Uses its own Redis connection with the
 * offline queue disabled so that, when Redis is down, enqueueing fails fast
 * (→ 503) instead of buffering a Notification we could not durably accept.
 */
@Injectable()
export class DeliveryQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryQueue.name);
  readonly queue: Queue<DeliveryJobData>;

  constructor(
    config: AppConfigService,
    private readonly redis: RedisService,
  ) {
    this.queue = new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, {
      prefix: config.redisBullPrefix,
      connection: {
        host: config.redisHost,
        port: config.redisPort,
        password: config.redisPassword || undefined,
        db: config.redisDb,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      },
    });
    this.queue.on('error', (err) =>
      this.logger.error(`Delivery queue Redis error: ${err.message}`),
    );
  }

  async onModuleInit() {
    await this.queue.waitUntilReady();
  }

  async onModuleDestroy() {
    await this.queue.close();
  }

  /** Adds one `deliver-notification` job per Integration, atomically. */
  async enqueue(
    integrationIds: string[],
    data: Omit<DeliveryJobData, 'integrationId'>,
  ): Promise<number> {
    const priority = BULLMQ_PRIORITY[data.notification.priority];
    await this.queue.addBulk(
      integrationIds.map((integrationId) => ({
        name: DELIVERY_JOB_NAME,
        data: { ...data, integrationId },
        opts: {
          priority,
          attempts: DELIVERY_ATTEMPTS,
          backoff: { type: DELIVERY_BACKOFF_TYPE, delay: DELIVERY_BACKOFF_BASE_MS },
          removeOnComplete: true,
          removeOnFail: true,
        },
      })),
    );
    return integrationIds.length;
  }

  /** Live counts only; degrades to `available: false` if Redis is down. */
  async status(timeoutMs = 2000): Promise<QueueStatus> {
    if (this.redis.isFaulty()) {
      return { available: false, counts: null };
    }
    try {
      const raw = await Promise.race([
        this.queue.getJobCounts(
          'waiting',
          'prioritized',
          'paused',
          'active',
          'delayed',
          'failed',
          'completed',
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), timeoutMs),
        ),
      ]);
      return {
        available: true,
        counts: {
          waiting: (raw.waiting ?? 0) + (raw.prioritized ?? 0) + (raw.paused ?? 0),
          active: raw.active ?? 0,
          delayed: raw.delayed ?? 0,
          failed: raw.failed ?? 0,
          completed: raw.completed ?? 0,
        },
      };
    } catch {
      return { available: false, counts: null };
    }
  }
}
