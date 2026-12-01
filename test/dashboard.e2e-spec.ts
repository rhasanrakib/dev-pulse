import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Agent,
  createTestApp,
  loginAdmin,
  startWebhookServer,
  waitFor,
} from './support/test-app';
import { RedisService } from '../src/modules/redis/redis.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import { DeliveryQueue } from '../src/modules/queue/delivery-queue.service';
import { DeliveryWorker } from '../src/modules/queue/delivery.worker';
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

const SLUG = 'e2e-dashboard';
const PREFIX = 'E2E Dashboard ';
const LONG = 30000;

function metric(html: string, id: string): number {
  const m = html.match(new RegExp(`id="${id}">\\s*(\\d+)\\s*<`));
  if (!m) throw new Error(`metric ${id} not found`);
  return Number(m[1]);
}

describe('Admin Dashboard overview & live Queue Status (E2E)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let redis: RedisService;
  let queue: DeliveryQueue;
  let worker: DeliveryWorker;
  let projectModel: Model<ProjectDocument>;
  let typeModel: Model<NotificationTypeDocument>;
  let integrationModel: Model<IntegrationDocument>;
  let routeModel: Model<NotificationRouteDocument>;
  let apiKey: string;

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
      hang: () => {
        /* never respond: keeps the Delivery active until the timeout */
      },
    });
    app = await createTestApp({ PROVIDER_TIMEOUT_MS: '3000', QUEUE_CONCURRENCY: '1' });
    ({ agent } = await loginAdmin(app));
    redis = app.get(RedisService);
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
    apiKey = created.rawApiKey;
    const projectId = created.project._id.toString();

    const hang = await app.get(IntegrationsService).create({
      name: `${PREFIX}Hang`,
      provider: 'discord',
      webhookUrl: `${webhook.baseUrl}/hang/target`,
      projectIds: [projectId],
    });
    const type = await app
      .get(NotificationTypesService)
      .create(projectId, { key: 'dash.type', name: 'Dash' });
    await app
      .get(RoutingService)
      .setRoute(projectId, type._id.toString(), hang._id.toString(), true);
  }, LONG);

  afterAll(async () => {
    redis.setFaultInjected(false);
    if (worker.worker.isPaused()) worker.worker.resume();
    await queue.queue.drain(true);
    await cleanup();
    await app.close();
    await webhook.close();
  }, LONG);

  it('shows live configuration counts that match MongoDB', async () => {
    const page = await agent.get('/admin/dashboard');
    expect(page.status).toBe(200);

    expect(metric(page.text, 'metric-projects')).toBe(await projectModel.countDocuments());
    expect(metric(page.text, 'metric-projects-enabled')).toBe(
      await projectModel.countDocuments({ enabled: true }),
    );
    expect(metric(page.text, 'metric-integrations')).toBe(
      await integrationModel.countDocuments(),
    );
    expect(metric(page.text, 'metric-integrations-enabled')).toBe(
      await integrationModel.countDocuments({ enabled: true }),
    );
    expect(metric(page.text, 'metric-types')).toBe(await typeModel.countDocuments());
    expect(metric(page.text, 'metric-routes')).toBe(
      await routeModel.countDocuments({ enabled: true }),
    );

    // Counts are live: disabling an Integration is reflected immediately
    const before = metric(page.text, 'metric-integrations-enabled');
    const hang = await integrationModel.findOne({ name: `${PREFIX}Hang` });
    await app.get(IntegrationsService).toggleEnabled(hang!._id.toString());
    const after = await agent.get('/admin/dashboard');
    expect(metric(after.text, 'metric-integrations-enabled')).toBe(before - 1);
    await app.get(IntegrationsService).toggleEnabled(hang!._id.toString());
  });

  it('contains no Notification or Delivery history or analytics', async () => {
    const page = await agent.get('/admin/dashboard');
    expect(page.text).toContain('id="queue-summary"');
    for (const phrase of [
      /recent notifications/i,
      /notification history/i,
      /delivery history/i,
      /success rate/i,
      /last 24 ?h/i,
      /sent today/i,
      /delivered today/i,
      /total notifications/i,
    ]) {
      expect(page.text).not.toMatch(phrase);
    }
  });

  it('reflects waiting, active and delayed jobs on the Queue Status page', async () => {
    const send = () =>
      request(app.getHttpServer())
        .post('/api/v1/notifications')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ type: 'dash.type', title: 't', message: 'm' });

    await worker.worker.pause();
    expect((await send()).body.queued).toBe(1);
    expect((await send()).body.queued).toBe(1);

    let page = await agent.get('/admin/queue');
    expect(page.status).toBe(200);
    expect(metric(page.text, 'queue-waiting')).toBe(2);
    expect(metric(page.text, 'queue-active')).toBe(0);
    expect(page.text).toContain('Redis connected');

    const dash = await agent.get('/admin/dashboard');
    expect(metric(dash.text, 'queue-waiting')).toBe(2);

    // Resume: with concurrency 1, one Delivery hangs (active), one waits
    worker.worker.resume();
    await waitFor(() => webhook.receivedAt('/hang').length === 1);
    page = await agent.get('/admin/queue');
    expect(metric(page.text, 'queue-active')).toBe(1);
    expect(metric(page.text, 'queue-waiting')).toBe(1);

    // After the 3s timeout the first Delivery is retried with backoff → delayed
    await waitFor(
      async () => metric((await agent.get('/admin/queue')).text, 'queue-delayed') >= 1,
      { timeoutMs: 8000, intervalMs: 200 },
    );
  }, LONG);

  it('explains why Completed and Failed stay at 0', async () => {
    const page = await agent.get('/admin/queue');
    expect(page.text).toContain('id="pruning-notice"');
    expect(page.text).toContain('Why Completed and Failed normally read 0');
    expect(page.text).toContain('ADR 0001');
    expect(metric(page.text, 'queue-completed')).toBe(0);
    expect(metric(page.text, 'queue-failed')).toBe(0);
  });

  it('degrades gracefully when Redis is unreachable', async () => {
    redis.setFaultInjected(true);
    try {
      const queuePage = await agent.get('/admin/queue');
      expect(queuePage.status).toBe(200);
      expect(queuePage.text).toContain('id="queue-unavailable"');
      expect(queuePage.text).toContain('Redis unreachable');
      expect(queuePage.text).toContain('id="pruning-notice"');

      const dash = await agent.get('/admin/dashboard');
      expect(dash.status).toBe(200);
      expect(dash.text).toContain('id="queue-unavailable"');
      expect(metric(dash.text, 'metric-projects')).toBeGreaterThan(0);
    } finally {
      redis.setFaultInjected(false);
    }
  });
});
