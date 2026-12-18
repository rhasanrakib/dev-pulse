import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { DEPLOY_JOB_NAME, DEPLOY_QUEUE_NAME } from '../../common/constants/deployments.constants';
import type { DeployJobData } from './interfaces/deploy-job-data.interface';
import type { QueueStatus } from '../queue/interfaces/queue-status.interface';

/**
 * The deployment queue. Global concurrency 1: exactly one deployment runs at
 * a time across every Dev Pulse process; the rest wait in order. Jobs are
 * pruned when done; the Deployment document is the record.
 */
@Injectable()
export class DeployQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeployQueue.name);
  readonly queue: Queue<DeployJobData>;

  constructor(
    config: AppConfigService,
    private readonly redis: RedisService,
  ) {
    this.queue = new Queue<DeployJobData>(DEPLOY_QUEUE_NAME, {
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
    this.queue.on('error', (err) => this.logger.error(`Deployment queue Redis error: ${err.message}`));
  }

  async onModuleInit() {
    await this.queue.waitUntilReady();
    await this.queue.setGlobalConcurrency(1);
  }

  async onModuleDestroy() {
    await this.queue.close();
  }

  async enqueue(deploymentId: string): Promise<void> {
    await this.queue.add(
      DEPLOY_JOB_NAME,
      { deploymentId },
      { jobId: deploymentId, attempts: 1, removeOnComplete: true, removeOnFail: true },
    );
  }

  /** Removes a waiting job. False when it is already running (or gone). */
  async removeWaiting(deploymentId: string): Promise<boolean> {
    const job = await this.queue.getJob(deploymentId);
    if (!job) return false;
    const state = await job.getState();
    if (state === 'active') return false;
    await job.remove().catch(() => undefined);
    return true;
  }

  async isQueued(deploymentId: string): Promise<boolean> {
    const job = await this.queue.getJob(deploymentId);
    return !!job;
  }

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
