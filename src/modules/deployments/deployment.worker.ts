import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { AppConfigService } from '../config/app-config.service';
import { DeploymentRunner } from './deployment-runner.service';
import { DeploymentsService } from './deployments.service';
import { DEPLOY_QUEUE_NAME } from '../../common/constants/deployments.constants';
import type { DeployJobData } from './interfaces/deploy-job-data.interface';

const CANCEL_POLL_MS = 1000;

/**
 * Takes deployments off the queue one at a time. The queue's global
 * concurrency of 1 keeps it to one across all processes; a job is never
 * retried (a half-run deployment is not safe to repeat blindly).
 */
@Injectable()
export class DeploymentWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeploymentWorker.name);
  private _worker?: Worker<DeployJobData>;
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly config: AppConfigService,
    private readonly runner: DeploymentRunner,
    private readonly deployments: DeploymentsService,
  ) {}

  get worker(): Worker<DeployJobData> {
    if (!this._worker) throw new Error('Deployment worker not started');
    return this._worker;
  }

  onApplicationBootstrap() {
    this._worker = new Worker<DeployJobData>(DEPLOY_QUEUE_NAME, (job) => this.process(job), {
      prefix: this.config.redisBullPrefix,
      concurrency: 1,
      maxStalledCount: 0,
      // Builds can run long; the lock is renewed while the job runs
      lockDuration: 60_000,
      connection: {
        host: this.config.redisHost,
        port: this.config.redisPort,
        password: this.config.redisPassword || undefined,
        db: this.config.redisDb,
        maxRetriesPerRequest: null,
      },
    });
    this._worker.on('failed', (job, err) => {
      if (!job) return;
      this.logger.warn(`Deployment job ${job.data.deploymentId} failed: ${err.message}`);
      // A stalled job (its process died) never ran to the end: record that
      void this.deployments.findById(job.data.deploymentId).then((d) => {
        if (d && ['queued', 'building', 'transferring', 'deploying'].includes(d.status)) {
          return this.deployments.finish(job.data.deploymentId, 'failed', `Interrupted: ${err.message}`);
        }
      });
    });
    this._worker.on('error', (err) => this.logger.error(`Deployment worker error: ${err.message}`));
  }

  async onModuleDestroy() {
    for (const c of this.running.values()) c.abort();
    await this._worker?.close();
  }

  async process(job: Job<DeployJobData>) {
    const id = job.data.deploymentId;
    const controller = new AbortController();
    this.running.set(id, controller);
    const poll = setInterval(() => {
      void this.deployments.cancelRequested(id).then((yes) => {
        if (yes && !controller.signal.aborted) controller.abort();
      }).catch(() => undefined);
    }, CANCEL_POLL_MS);
    try {
      await this.runner.run(id, controller.signal);
    } finally {
      clearInterval(poll);
      this.running.delete(id);
    }
  }
}
