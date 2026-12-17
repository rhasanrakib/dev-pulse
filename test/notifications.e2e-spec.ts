import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createTestApp, startWebhookServer, waitFor } from './support/test-app';
import { RedisService } from '../src/modules/redis/redis.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import { DeliveryQueue } from '../src/modules/queue/delivery-queue.service';
import { DeliveryWorker } from '../src/modules/queue/delivery.worker';
import {
  ConfigCacheInvalidationError,
  ConfigCacheService,
} from '../src/modules/cache/config-cache.service';
import { AppConfigService } from '../src/modules/config/app-config.service';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import {
  NotificationType,
  NotificationTypeDocument,
} from '../src/modules/notification-types/schemas/notification-type.schema';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';
import {
  NotificationRoute,
  NotificationRouteDocument,
} from '../src/modules/routing/schemas/notification-route.schema';

const SLUG = 'e2e-notifications';
const PREFIX = 'E2E Notify ';
const LONG = 30000;

describe('Notification Ingestion API & async BullMQ delivery (E2E)', () => {
  let app: NestExpressApplication;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let redis: RedisService;
  let types: NotificationTypesService;
  let integrations: IntegrationsService;
  let routing: RoutingService;
  let queue: DeliveryQueue;
  let worker: DeliveryWorker;
  let projectModel: Model<ProjectDocument>;
  let typeModel: Model<NotificationTypeDocument>;
  let integrationModel: Model<IntegrationDocument>;
  let routeModel: Model<NotificationRouteDocument>;

  let projectId: string;
  let apiKey: string;

  const send = (body: unknown) =>
    request(app.getHttpServer())
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${apiKey}`)
      .send(body as object);

  async function makeIntegration(
    name: string,
    path: string,
    provider: 'discord' | 'slack' = 'discord',
  ): Promise<string> {
    const doc = await integrations.create({
      name: PREFIX + name,
      provider,
      webhookUrl: `${webhook.baseUrl}/${path}`,
      projectIds: [projectId],
    });
    return doc._id.toString();
  }

  async function makeType(key: string, ...integrationIds: string[]) {
    const type = await types.create(projectId, { key, name: key });
    for (const id of integrationIds) {
      await routing.setRoute(projectId, type._id.toString(), id, true);
    }
    return type._id.toString();
  }

  async function queueIdle() {
    const c = await queue.queue.getJobCounts(
      'waiting',
      'prioritized',
      'paused',
      'active',
      'delayed',
    );
    return Object.values(c).every((n) => n === 0);
  }

  async function cleanup() {
    const projects = await projectModel.find({ slug: SLUG });
    const ids = projects.map((p) => p._id);
    await routeModel.deleteMany({ projectId: { $in: ids } });
    await typeModel.deleteMany({ projectId: { $in: ids } });
    await projectModel.deleteMany({ _id: { $in: ids } });
    await integrationModel.deleteMany({ name: { $regex: `^${PREFIX}` } });
  }

  beforeAll(async () => {
    webhook = await startWebhookServer({
      flaky: (_req, res, attempt) =>
        attempt === 1 ? res.writeHead(503).end() : res.writeHead(204).end(),
      limited: (_req, res, attempt) =>
        attempt === 1
          ? res.writeHead(429, { 'Retry-After': '1' }).end()
          : res.writeHead(204).end(),
      gone: (_req, res) => res.writeHead(404).end(),
    });

    app = await createTestApp({
      PROVIDER_TIMEOUT_MS: '1000',
      QUEUE_CONCURRENCY: '1',
    });
    redis = app.get(RedisService);
    types = app.get(NotificationTypesService);
    integrations = app.get(IntegrationsService);
    routing = app.get(RoutingService);
    queue = app.get(DeliveryQueue);
    worker = app.get(DeliveryWorker);
    projectModel = app.get(getModelToken(Project.name));
    typeModel = app.get(getModelToken(NotificationType.name));
    integrationModel = app.get(getModelToken(Integration.name));
    routeModel = app.get(getModelToken(NotificationRoute.name));

    await cleanup();
    await queue.queue.drain(true);

    const created = await app
      .get(ProjectsService)
      .create({ name: `${PREFIX}Project`, slug: SLUG });
    projectId = created.project._id.toString();
    apiKey = created.rawApiKey;
  }, LONG);

  afterAll(async () => {
    redis.setFaultInjected(false);
    if (worker.worker.isPaused()) worker.worker.resume();
    await cleanup();
    await app.close();
    await webhook.close();
  }, LONG);

  beforeEach(() => webhook.reset());

  describe('validation and acceptance', () => {
    beforeAll(async () => {
      await makeType('valid.type');
    });

    it('rejects requests without a valid API key (401)', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/notifications')
        .send({ type: 'valid.type', title: 't', message: 'm' });
      expect(res.status).toBe(401);
    });

    it.each([
      ['missing title', { type: 'valid.type', message: 'm' }],
      ['missing message', { type: 'valid.type', title: 't' }],
      ['bad type key', { type: 'Bad Key!', title: 't', message: 'm' }],
      ['title > 200', { type: 'valid.type', title: 'x'.repeat(201), message: 'm' }],
      ['message > 4000', { type: 'valid.type', title: 't', message: 'x'.repeat(4001) }],
      ['unknown priority', { type: 'valid.type', title: 't', message: 'm', priority: 'urgent' }],
      ['nested metadata', { type: 'valid.type', title: 't', message: 'm', metadata: { a: { b: 1 } } }],
      ['metadata array', { type: 'valid.type', title: 't', message: 'm', metadata: [1] }],
      [
        '21 metadata entries',
        {
          type: 'valid.type',
          title: 't',
          message: 'm',
          metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i])),
        },
      ],
      ['metadata key > 64', { type: 'valid.type', title: 't', message: 'm', metadata: { ['k'.repeat(65)]: 1 } }],
      ['metadata value > 500', { type: 'valid.type', title: 't', message: 'm', metadata: { k: 'v'.repeat(501) } }],
      ['unknown field', { type: 'valid.type', title: 't', message: 'm', extra: true }],
    ])('returns 400 for %s', async (_label, body) => {
      const res = await send(body);
      expect(res.status).toBe(400);
    });

    it('returns 413 for a body over 16 KB', async () => {
      const res = await send({
        type: 'valid.type',
        title: 't',
        message: 'm',
        metadata: Object.fromEntries(
          Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v'.repeat(900)]),
        ),
      });
      expect(res.status).toBe(413);
    });

    it('returns 202 queued: 0 when the type has no Routes', async () => {
      const res = await send({ type: 'valid.type', title: 't', message: 'm' });
      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        status: 'accepted',
        queued: 0,
        message: 'No enabled delivery routes',
      });
    });

    it('returns 202 queued: 0 when the type is disabled', async () => {
      const id = await makeIntegration('Muted Target', 'muted-target');
      const typeId = await makeType('muted.type', id);
      await types.toggleEnabled(typeId);

      const res = await send({ type: 'muted.type', title: 't', message: 'm' });
      expect(res.status).toBe(202);
      expect(res.body.queued).toBe(0);
    });

    it('returns 202 queued: 0 when the only routed Integration is disabled', async () => {
      const id = await makeIntegration('Disabled Target', 'disabled-target');
      await makeType('to.disabled', id);
      await integrations.toggleEnabled(id);

      const res = await send({ type: 'to.disabled', title: 't', message: 'm' });
      expect(res.body.queued).toBe(0);
    });

    it('returns 503 and queues nothing when Redis is unavailable', async () => {
      const id = await makeIntegration('Outage Target', 'outage-target');
      await makeType('outage.type', id);

      redis.setFaultInjected(true);
      const res = await send({ type: 'outage.type', title: 't', message: 'm' });
      redis.setFaultInjected(false);

      expect(res.status).toBe(503);
      expect(res.body.message).toContain('temporarily unavailable');
      await new Promise((r) => setTimeout(r, 200));
      expect(webhook.receivedAt('/outage-target')).toHaveLength(0);
    });
  });

  describe('Notification Type auto-registration', () => {
    const listTypes = () =>
      request(app.getHttpServer())
        .get('/api/v1/notification-types')
        .set('Authorization', `Bearer ${apiKey}`);

    it('auto-registers an unknown type as enabled with zero Routes (202, queued: 0)', async () => {
      const res = await send({ type: 'auto.deploy_success', title: 't', message: 'm' });
      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        status: 'accepted',
        queued: 0,
        typeRegistered: true,
        message:
          'Notification Type "auto.deploy_success" was auto-registered; enable a Route to deliver it',
      });

      const listed = (await listTypes()).body.find(
        (t: any) => t.key === 'auto.deploy_success',
      );
      expect(listed).toMatchObject({
        name: 'Auto Deploy Success',
        enabled: true,
        autoRegistered: true,
      });
      expect(await routeModel.countDocuments({ notificationTypeId: listed.id })).toBe(0);
    });

    it('reuses the type on later sends without creating a duplicate', async () => {
      await send({ type: 'auto.repeat', title: 't', message: 'm' });
      const res = await send({ type: 'auto.repeat', title: 't', message: 'm' });

      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        status: 'accepted',
        queued: 0,
        message: 'No enabled delivery routes',
      });
      expect(await typeModel.countDocuments({ key: 'auto.repeat' })).toBe(1);
    });

    it('creates exactly one type when concurrent sends race on a new key', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          send({ type: 'auto.race', title: 't', message: 'm' }),
        ),
      );
      expect(results.every((r) => r.status === 202)).toBe(true);
      expect(results.filter((r) => r.body.typeRegistered)).toHaveLength(1);
      expect(await typeModel.countDocuments({ key: 'auto.race' })).toBe(1);
    });

    it('delivers once an admin enables a Route for the auto-registered type', async () => {
      await send({ type: 'auto.routed', title: 't', message: 'm' });
      const typeDoc = await typeModel.findOne({ key: 'auto.routed' });
      const id = await makeIntegration('Auto Routed', 'auto-routed');
      await routing.setRoute(projectId, typeDoc!._id.toString(), id, true);

      const res = await send({ type: 'auto.routed', title: 't', message: 'm' });
      expect(res.body).toEqual({ status: 'accepted', queued: 1 });
      await waitFor(() => webhook.receivedAt('/auto-routed').length === 1);
    }, LONG);

    it('returns 422 once the Project reaches the Notification Type cap', async () => {
      const config = app.get(AppConfigService);
      const count = await typeModel.countDocuments({ projectId });
      Object.defineProperty(config, 'maxNotificationTypesPerProject', {
        configurable: true,
        get: () => count,
      });
      try {
        const res = await send({ type: 'auto.over_cap', title: 't', message: 'm' });
        expect(res.status).toBe(422);
        expect(res.body.message).toContain('maximum');
        expect(await typeModel.countDocuments({ key: 'auto.over_cap' })).toBe(0);

        // Already-registered keys keep working at the cap
        const ok = await send({ type: 'auto.repeat', title: 't', message: 'm' });
        expect(ok.status).toBe(202);
      } finally {
        delete (config as any).maxNotificationTypesPerProject;
      }
    });

    it('still accepts when cache invalidation fails after auto-registering', async () => {
      const cache = app.get(ConfigCacheService);
      const original = cache.invalidate.bind(cache);
      cache.invalidate = async (key: string) => {
        throw new ConfigCacheInvalidationError(key, new Error('boom'));
      };
      try {
        const res = await send({ type: 'auto.stale_cache', title: 't', message: 'm' });
        expect(res.status).toBe(202);
        expect(res.body.typeRegistered).toBe(true);
      } finally {
        cache.invalidate = original;
      }

      // Cache still lacks the key: the second send finds it in MongoDB
      const again = await send({ type: 'auto.stale_cache', title: 't', message: 'm' });
      expect(again.status).toBe(202);
      expect(again.body.typeRegistered).toBeUndefined();
      expect(await typeModel.countDocuments({ key: 'auto.stale_cache' })).toBe(1);
    });
  });

  describe('fan-out and delivery', () => {
    it('fans out to every enabled Route and delivers Discord + Slack payloads', async () => {
      const d = await makeIntegration('Fanout Discord', 'fanout-discord', 'discord');
      const s = await makeIntegration('Fanout Slack', 'fanout-slack', 'slack');
      await makeType('deploy.failed', d, s);

      const res = await send({
        type: 'deploy.failed',
        title: 'Deploy failed',
        message: 'Build #42 failed',
        priority: 'high',
        metadata: { region: 'eu-west-1', attempt: 2 },
      });
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ status: 'accepted', queued: 2 });

      await waitFor(
        () =>
          webhook.receivedAt('/fanout-discord').length === 1 &&
          webhook.receivedAt('/fanout-slack').length === 1,
      );

      const discordBody = webhook.receivedAt('/fanout-discord')[0].body;
      expect(discordBody.embeds[0]).toMatchObject({
        title: 'Deploy failed',
        description: 'Build #42 failed',
      });
      expect(discordBody.embeds[0].fields).toEqual(
        expect.arrayContaining([
          { name: 'Project', value: `${PREFIX}Project`, inline: true },
          { name: 'Type', value: 'deploy.failed', inline: true },
          { name: 'region', value: 'eu-west-1', inline: true },
        ]),
      );
      const slackBody = webhook.receivedAt('/fanout-slack')[0].body;
      expect(slackBody.blocks[0].text.text).toBe('Deploy failed');

      await waitFor(queueIdle);
      const counts = await queue.queue.getJobCounts('completed', 'failed');
      expect(counts).toEqual({ completed: 0, failed: 0 });
    }, LONG);

    it("uses the Integration's Discord bot identity", async () => {
      const discord = (
        await integrations.create({
          name: `${PREFIX}Bot Discord`,
          provider: 'discord',
          webhookUrl: `${webhook.baseUrl}/bot-discord`,
          username: 'Integration Bot',
          avatarUrl: 'https://cdn.example.com/integration.png',
          projectIds: [projectId],
        })
      )._id.toString();
      const slack = await makeIntegration('Bot Slack', 'bot-slack', 'slack');
      await makeType('bot.identity', discord, slack);

      await send({ type: 'bot.identity', title: 't', message: 'm' });
      await waitFor(() => webhook.receivedAt('/bot-discord').length === 1);
      expect(webhook.receivedAt('/bot-discord')[0].body).toMatchObject({
        username: 'Integration Bot',
        avatar_url: 'https://cdn.example.com/integration.png',
      });

      // Slack payloads never carry Discord fields
      await waitFor(() => webhook.receivedAt('/bot-slack').length === 1);
      const slackBody = webhook.receivedAt('/bot-slack')[0].body;
      expect(slackBody).not.toHaveProperty('username');
      expect(slackBody).not.toHaveProperty('avatar_url');
    }, LONG);

    it('enqueues deliver-notification jobs with priority, attempts, backoff and pruning options', async () => {
      const id = await makeIntegration('Opts Target', 'opts-target');
      await makeType('opts.type', id);

      await worker.worker.pause();
      try {
        await send({ type: 'opts.type', title: 't', message: 'm', priority: 'critical' });
        const [job] = await queue.queue.getJobs(['prioritized', 'waiting']);
        expect(job.name).toBe('deliver-notification');
        expect(job.queueName).toBe('devrelay-notifications');
        expect(job.data.integrationId).toBe(id);
        expect(job.opts).toMatchObject({
          priority: 1,
          attempts: 3,
          backoff: { delay: 2000 },
          removeOnComplete: true,
          removeOnFail: true,
        });
        const keys = await redis
          .getClient()
          .keys(`${process.env.REDIS_BULL_PREFIX}:devrelay-notifications:*`);
        expect(keys.length).toBeGreaterThan(0);
      } finally {
        worker.worker.resume();
      }
      await waitFor(() => webhook.receivedAt('/opts-target').length === 1);
    }, LONG);

    it('delivers higher-priority Notifications first', async () => {
      const id = await makeIntegration('Priority Target', 'priority-target');
      await makeType('prio.type', id);

      await worker.worker.pause();
      for (const priority of ['low', 'normal', 'critical', 'high']) {
        await send({ type: 'prio.type', title: priority, message: 'm', priority });
      }
      worker.worker.resume();

      await waitFor(() => webhook.receivedAt('/priority-target').length === 4);
      expect(
        webhook.receivedAt('/priority-target').map((r) => r.body.embeds[0].title),
      ).toEqual(['critical', 'high', 'normal', 'low']);
    }, LONG);
  });

  describe('worker-time Integration consistency', () => {
    it('drops a queued Delivery when its Integration is disabled before sending', async () => {
      const id = await makeIntegration('Recheck Disable', 'recheck-disable');
      await makeType('recheck.disable', id);

      await worker.worker.pause();
      expect((await send({ type: 'recheck.disable', title: 't', message: 'm' })).body.queued).toBe(1);
      await integrations.toggleEnabled(id);
      worker.worker.resume();

      await waitFor(queueIdle);
      await new Promise((r) => setTimeout(r, 200));
      expect(webhook.receivedAt('/recheck-disable')).toHaveLength(0);
    }, LONG);

    it('drops a queued Delivery when its Integration is deleted before sending', async () => {
      const id = await makeIntegration('Recheck Delete', 'recheck-delete');
      await makeType('recheck.delete', id);

      await worker.worker.pause();
      await send({ type: 'recheck.delete', title: 't', message: 'm' });
      await integrations.delete(id);
      worker.worker.resume();

      await waitFor(queueIdle);
      await new Promise((r) => setTimeout(r, 200));
      expect(webhook.receivedAt('/recheck-delete')).toHaveLength(0);
    }, LONG);

    it('drops a queued Delivery when its Integration no longer belongs to the Project', async () => {
      const id = await makeIntegration('Recheck Unassign', 'recheck-unassign');
      await makeType('recheck.unassign', id);

      await worker.worker.pause();
      expect((await send({ type: 'recheck.unassign', title: 't', message: 'm' })).body.queued).toBe(1);
      // As left behind when the Integration's last Project is deleted
      await integrationModel.updateOne({ _id: id }, { $set: { projectIds: [] } });
      await app
        .get(ConfigCacheService)
        .invalidate(app.get(ConfigCacheService).buildKey('integration', id));
      worker.worker.resume();

      await waitFor(queueIdle);
      await new Promise((r) => setTimeout(r, 200));
      expect(webhook.receivedAt('/recheck-unassign')).toHaveLength(0);
    }, LONG);

    it('uses the latest credentials when the webhook URL changes while queued', async () => {
      const id = await makeIntegration('Recheck Rotate', 'rotate-old');
      await makeType('recheck.rotate', id);

      await worker.worker.pause();
      await send({ type: 'recheck.rotate', title: 't', message: 'm' });
      await integrations.update(id, {
        name: `${PREFIX}Recheck Rotate`,
        webhookUrl: `${webhook.baseUrl}/rotate-new`,
        projectIds: [projectId],
      });
      worker.worker.resume();

      await waitFor(() => webhook.receivedAt('/rotate-new').length === 1);
      expect(webhook.receivedAt('/rotate-old')).toHaveLength(0);
    }, LONG);
  });

  describe('retry policy', () => {
    it('retries a 5xx with exponential backoff and then delivers', async () => {
      const id = await makeIntegration('Flaky', 'flaky/target');
      await makeType('flaky.type', id);

      await send({ type: 'flaky.type', title: 't', message: 'm' });
      await waitFor(() => webhook.receivedAt('/flaky').length === 2, { timeoutMs: 10000 });

      const [first, second] = webhook.receivedAt('/flaky');
      expect(second.at - first.at).toBeGreaterThanOrEqual(1900);
      await waitFor(queueIdle);
    }, LONG);

    it('waits Retry-After on 429 instead of the exponential delay', async () => {
      const id = await makeIntegration('Limited', 'limited/target');
      await makeType('limited.type', id);

      await send({ type: 'limited.type', title: 't', message: 'm' });
      await waitFor(() => webhook.receivedAt('/limited').length === 2, { timeoutMs: 10000 });

      const [first, second] = webhook.receivedAt('/limited');
      const gap = second.at - first.at;
      expect(gap).toBeGreaterThanOrEqual(900);
      expect(gap).toBeLessThan(1900);
    }, LONG);

    it('fails a permanent 4xx immediately without retrying, and prunes the job', async () => {
      const id = await makeIntegration('Gone', 'gone/target');
      await makeType('gone.type', id);

      await send({ type: 'gone.type', title: 't', message: 'm' });
      await waitFor(() => webhook.receivedAt('/gone').length === 1);
      await waitFor(queueIdle);
      await new Promise((r) => setTimeout(r, 2500));

      expect(webhook.receivedAt('/gone')).toHaveLength(1);
      expect(await queue.queue.getJobCounts('failed', 'delayed')).toEqual({
        failed: 0,
        delayed: 0,
      });
    }, LONG);

    it('isolates sibling Deliveries from a failing Integration', async () => {
      const bad = await makeIntegration('Sibling Bad', 'gone/sibling');
      const good = await makeIntegration('Sibling Good', 'sibling-good', 'slack');
      await makeType('sibling.type', bad, good);

      const res = await send({ type: 'sibling.type', title: 't', message: 'm' });
      expect(res.body.queued).toBe(2);
      await waitFor(() => webhook.receivedAt('/sibling-good').length === 1);
      await waitFor(() => webhook.receivedAt('/gone/sibling').length === 1);
    }, LONG);
  });
});
