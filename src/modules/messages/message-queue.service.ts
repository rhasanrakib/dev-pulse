import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { MESSAGE_ATTEMPTS, MESSAGE_JOB_NAME, MESSAGE_QUEUE_NAME } from '../../common/constants/messages.constants';
import { MESSAGE_BACKOFF_BASE_MS, MESSAGE_BACKOFF_TYPE } from '../../common/constants/messages.constants';
import type { MessageJobData } from './interfaces/message-job-data.interface';
import type { QueueStatus } from '../queue/interfaces/queue-status.interface';

/**
 * Producer for the Message queue, separate from the Notification queue so
 * large email jobs never hold up chat Deliveries. Offline queue disabled:
 * when Redis is down, enqueueing fails fast and the API answers 503.
 */
@Injectable()
export class MessageQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MessageQueue.name);
  readonly queue: Queue<MessageJobData>;

  constructor(
    config: AppConfigService,
    private readonly redis: RedisService,
  ) {
    this.queue = new Queue<MessageJobData>(MESSAGE_QUEUE_NAME, {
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
      this.logger.error(`Message queue Redis error: ${err.message}`),
    );
  }

  async onModuleInit() {
    await this.queue.waitUntilReady();
  }

  async onModuleDestroy() {
    await this.queue.close();
  }

  /** One job per Message, added atomically. The job id is the Message id. */
  async enqueue(jobs: MessageJobData[]): Promise<void> {
    await this.queue.addBulk(
      jobs.map((data) => ({
        name: MESSAGE_JOB_NAME,
        data,
        opts: {
          jobId: data.messageId,
          attempts: MESSAGE_ATTEMPTS,
          backoff: { type: MESSAGE_BACKOFF_TYPE, delay: MESSAGE_BACKOFF_BASE_MS },
          removeOnComplete: true,
          removeOnFail: true,
        },
      })),
    );
  }

  /** Live counts only; degrades to `available: false` if Redis is down. */
  async status(timeoutMs = 2000): Promise<QueueStatus> {
    if (this.redis.isFaulty()) return { available: false, counts: null };
    try {
      const raw = await Promise.race([
        this.queue.getJobCounts('waiting', 'prioritized', 'paused', 'active', 'delayed', 'failed', 'completed'),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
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
