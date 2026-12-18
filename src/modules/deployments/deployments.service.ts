import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import type { QueryFilter } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { ProjectAppsService } from '../projects/project-apps.service';
import { ServersService } from '../servers/servers.service';
import { DeployQueue } from './deploy-queue.service';
import { cancelKey } from '../../common/constants/deployments.constants';
import { Deployment, DeploymentDocument } from './schemas/deployment.schema';
import { ACTIVE_DEPLOYMENT_STATUSES } from '../../common/constants/deployments.constants';
import type { DeploymentStatus, DeploymentTrigger } from './interfaces/deployment.interface';
import type { DeploymentListFilter } from './interfaces/deployment-list-filter.interface';
import type { RequestedCommit } from './interfaces/requested-commit.interface';
import type { QueuedDeployment } from './interfaces/deployments.interface';
import { STOP_STEPS, REUSE_STEPS, BUILD_STEPS } from '../../common/constants/deployments.constants';

const PAGE_SIZE = 30;
const RUNNING: DeploymentStatus[] = ['building', 'transferring', 'deploying'];

@Injectable()
export class DeploymentsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeploymentsService.name);

  constructor(
    @InjectModel(Deployment.name) private readonly model: Model<DeploymentDocument>,
    private readonly apps: ProjectAppsService,
    private readonly servers: ServersService,
    private readonly queue: DeployQueue,
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    await this.recover().catch((err) => this.logger.error(`Deployment recovery failed: ${(err as Error).message}`));
  }

  /**
   * After a restart: a deployment marked running or queued whose job is no
   * longer in the queue can never finish, so it is marked failed.
   */
  async recover() {
    const stuck = await this.model.find({ status: { $in: ACTIVE_DEPLOYMENT_STATUSES } }).select('_id status').lean().exec();
    for (const d of stuck) {
      if (await this.queue.isQueued(d._id.toString())) continue;
      await this.finish(d._id.toString(), 'failed', d.status === 'queued' ? 'Lost from the queue (Redis was reset)' : 'Interrupted: Dev Pulse restarted during the deployment');
    }
  }

  async findById(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.model.findById(id).lean().exec();
  }

  /** Queues a build of the Project app's branch (or `commit`, from a push). */
  async deploy(projectId: string, by: string, trigger: 'manual' | 'webhook' = 'manual', commit?: RequestedCommit): Promise<QueuedDeployment> {
    const app = await this.apps.getById(projectId);
    // A build already waiting will pick up the newest commit: join it
    const waiting = await this.model
      .findOne({ projectId: app._id, status: 'queued', skipBuild: false, trigger: { $in: ['manual', 'webhook'] } })
      .lean()
      .exec();
    if (waiting) {
      await this.model
        .updateOne(
          { _id: waiting._id, status: 'queued' },
          { $set: { commit: commit ?? { sha: null, message: null, author: null }, branch: app.repo.branch, ...(trigger === 'webhook' ? {} : { triggeredBy: by }) } },
        )
        .exec();
      return { id: waiting._id.toString(), merged: true };
    }
    return this.create(app, { trigger, by, commit, skipBuild: false, imageTag: null });
  }

  /** Starts the image that is deployed now again, without building. */
  async redeploy(projectId: string, by: string): Promise<QueuedDeployment> {
    const app = await this.apps.getById(projectId);
    if (!app.currentImageTag) throw new BadRequestException('Nothing has been deployed yet');
    const current = app.currentDeploymentId ? await this.model.findById(app.currentDeploymentId).lean().exec() : null;
    return this.create(app, {
      trigger: 'redeploy', by, skipBuild: true, imageTag: app.currentImageTag, commit: current?.commit, composeFile: current?.composeFile ?? null,
    });
  }

  /** Starts the image of an earlier successful deployment. */
  async rollback(projectId: string, deploymentId: string, by: string): Promise<QueuedDeployment> {
    const app = await this.apps.getById(projectId);
    const earlier = await this.findById(deploymentId);
    if (!earlier || earlier.projectId.toString() !== app._id.toString() || earlier.status !== 'succeeded' || !earlier.imageTag || earlier.trigger === 'stop') {
      throw new BadRequestException('Choose an earlier successful deployment of this Project');
    }
    return this.create(app, {
      trigger: 'rollback', by, skipBuild: true, imageTag: earlier.imageTag, commit: earlier.commit, composeFile: earlier.composeFile ?? null,
    });
  }

  /** Queues `docker compose down` on every run Server. */
  async stop(projectId: string, by: string): Promise<QueuedDeployment> {
    const app = await this.apps.getById(projectId);
    return this.create(app, { trigger: 'stop', by, skipBuild: true, imageTag: app.currentImageTag });
  }

  private async create(
    app: Awaited<ReturnType<ProjectAppsService['getById']>>,
    opts: {
      trigger: DeploymentTrigger;
      by: string;
      skipBuild: boolean;
      imageTag: string | null;
      commit?: RequestedCommit | null;
      /** The repo compose file that came with the image (redeploy, rollback). */
      composeFile?: string | null;
    },
  ): Promise<QueuedDeployment> {
    const targets = await Promise.all(app.runServerIds.map((id) => this.servers.findById(id)));
    if (targets.some((t) => !t)) throw new ConflictException('A run server of this Project was deleted; fix it in Deploy settings');
    const steps = opts.trigger === 'stop' ? STOP_STEPS : opts.skipBuild ? REUSE_STEPS : BUILD_STEPS;
    const doc = await this.model.create({
      projectId: app.projectId,
      trigger: opts.trigger,
      triggeredBy: opts.by,
      branch: app.repo.branch,
      commit: opts.commit ?? {},
      imageTag: opts.imageTag,
      skipBuild: opts.skipBuild,
      composeFile: opts.composeFile ?? null,
      steps: steps.map((s) => ({ ...s, status: 'pending' })),
      targets: targets.map((t) => ({ serverId: t!._id, serverName: t!.name, status: 'pending' })),
      queuedAt: new Date(),
    });
    try {
      await this.queue.enqueue(doc._id.toString());
    } catch (err) {
      await this.finish(doc._id.toString(), 'failed', 'Queue unavailable: Redis could not be reached');
      this.logger.error(`Could not queue deployment ${doc._id}: ${(err as Error).message}`);
      throw new ServiceUnavailableException('The deployment queue is unavailable. Try again shortly.');
    }
    return { id: doc._id.toString(), merged: false };
  }

  /** Cancels a queued deployment at once, or asks the worker to stop a running one. */
  async cancel(id: string): Promise<'cancelled' | 'stopping'> {
    const d = await this.findById(id);
    if (!d) throw new NotFoundException('Deployment not found');
    if (!ACTIVE_DEPLOYMENT_STATUSES.includes(d.status)) throw new ConflictException('This deployment has already finished');
    if (d.status === 'queued' && (await this.queue.removeWaiting(id))) {
      await this.finish(id, 'cancelled', 'Cancelled before it started', { onlyIfStatus: 'queued' });
      return 'cancelled';
    }
    await this.redis.getClient().set(cancelKey(id), '1', 'EX', 3600);
    return 'stopping';
  }

  async cancelRequested(id: string): Promise<boolean> {
    return (await this.redis.getClient().exists(cancelKey(id))) === 1;
  }

  /** Marks a deployment finished; pending steps and targets become skipped. */
  async finish(id: string, status: 'succeeded' | 'failed' | 'cancelled', error: string | null, opts: { onlyIfStatus?: DeploymentStatus } = {}) {
    const d = await this.model.findById(id).lean().exec();
    if (!d) return;
    const leftover = status === 'cancelled' ? 'cancelled' : 'skipped';
    await this.model
      .updateOne(
        { _id: id, ...(opts.onlyIfStatus ? { status: opts.onlyIfStatus } : {}) },
        {
          $set: {
            status,
            error,
            finishedAt: new Date(),
            steps: d.steps.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: s.status === 'running' ? (status === 'cancelled' ? 'cancelled' : 'failed') : leftover, endedAt: s.status === 'running' ? new Date() : s.endedAt } : s)),
            targets: d.targets.map((t) => (t.status === 'pending' || t.status === 'running' ? { ...t, status: t.status === 'running' ? (status === 'cancelled' ? 'cancelled' : 'failed') : leftover } : t)),
          },
        },
      )
      .exec();
    await this.redis.getClient().del(cancelKey(id)).catch(() => undefined);
  }

  /** Deletes a Project's oldest deployments beyond the configured number. */
  async prune(projectId: Types.ObjectId, keepId: Types.ObjectId | null) {
    const old = await this.model
      .find({ projectId, status: { $nin: ACTIVE_DEPLOYMENT_STATUSES } })
      .sort({ createdAt: -1 })
      .skip(this.config.deploymentsKeepPerService)
      .select('_id')
      .lean()
      .exec();
    const ids = old.map((d) => d._id).filter((id) => !keepId || id.toString() !== keepId.toString());
    if (ids.length) await this.model.deleteMany({ _id: { $in: ids } }).exec();
  }

  /** The global queue: what runs now and what waits, in order. */
  async queueView() {
    const [running, waiting] = await Promise.all([
      this.model.find({ status: { $in: RUNNING } }).sort({ startedAt: 1 }).select('-log').lean().exec(),
      this.model.find({ status: 'queued' }).sort({ queuedAt: 1 }).select('-log').lean().exec(),
    ]);
    return { running, waiting };
  }

  async list(filter: DeploymentListFilter) {
    const query: QueryFilter<DeploymentDocument> = { status: { $nin: ['queued', ...RUNNING] } };
    if (filter.projectId && isValidObjectId(filter.projectId)) query.projectId = new Types.ObjectId(filter.projectId);
    if (filter.status && ['succeeded', 'failed', 'cancelled'].includes(filter.status)) query.status = filter.status as DeploymentStatus;
    const page = Math.max(1, Math.floor(filter.page) || 1);
    const [items, total] = await Promise.all([
      this.model.find(query).sort({ createdAt: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).select('-log').lean().exec(),
      this.model.countDocuments(query).exec(),
    ]);
    return { items, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
  }

  countSince(since: Date) {
    return Promise.all([
      this.model.countDocuments({ createdAt: { $gte: since }, status: 'succeeded' }).exec(),
      this.model.countDocuments({ createdAt: { $gte: since }, status: 'failed' }).exec(),
      this.model.countDocuments({ status: { $in: ACTIVE_DEPLOYMENT_STATUSES } }).exec(),
    ]).then(([succeeded, failed, active]) => ({ succeeded, failed, active }));
  }
}
