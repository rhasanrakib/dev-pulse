import crypto from 'node:crypto';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import type Redis from 'ioredis';
import { createTestApp, startWebhookServer, waitFor } from './support/test-app';
import { RedisService } from '../src/modules/redis/redis.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import { DeliveryQueue } from '../src/modules/queue/delivery-queue.service';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';

/**
 * ADR 0001 audit: after real fan-out, retry exhaustion and unrecoverable
 * failures, no Notification content survives anywhere — MongoDB holds only
 * configuration, and BullMQ jobs are pruned from Redis immediately.
 * `messages` is the email and SMS log (ADR 0005); it must never hold a
 * Notification either, which (b) checks. The deployment collections
 * (ssh_keys, servers, services, deployments, nginx_sites, certificates)
 * are configuration plus the deployment log of ADR 0006; cloudflare_tokens
 * holds only encrypted API tokens (zones and records stay in Cloudflare).
 */
const ALLOWED_COLLECTIONS = [
  'admin_users',
  'app_settings',
  'audit_events',
  'certificates',
  'cloudflare_tokens',
  'deployments',
  'integrations',
  'messages',
  'nginx_sites',
  'notification_routes',
  'notification_types',
  'project_tags',
  'projects',
  'servers',
  'ssh_keys',
  'wireguard_firewalls',
  'wireguard_hubs',
  'wireguard_networks',
  'wireguard_peers',
];
const SLUG = 'e2e-no-storage';
const PREFIX = 'E2E NoStorage ';
const LONG = 40000;

async function redisContains(client: Redis, needle: string): Promise<string[]> {
  const hits: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await client.scan(cursor, 'COUNT', 500);
    cursor = next;
    for (const key of keys) {
      const type = await client.type(key);
      let dump: unknown;
      if (type === 'string') dump = await client.get(key);
      else if (type === 'hash') dump = await client.hgetall(key);
      else if (type === 'list') dump = await client.lrange(key, 0, -1);
      else if (type === 'set') dump = await client.smembers(key);
      else if (type === 'zset') dump = await client.zrange(key, 0, -1);
      else if (type === 'stream') dump = await client.xrange(key, '-', '+');
      if (dump !== undefined && JSON.stringify(dump).includes(needle)) {
        hits.push(key);
      }
    }
  } while (cursor !== '0');
  return hits;
}

describe('Mandatory no-storage audit (E2E)', () => {
  let app: NestExpressApplication;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let redis: Redis;
  let queue: DeliveryQueue;
  let connection: Connection;
  let projectModel: Model<ProjectDocument>;
  let integrationModel: Model<IntegrationDocument>;
  let projectId: string;

  const marker = `NOSTORE-${crypto.randomBytes(8).toString('hex')}`;
  const bullPrefix = () => `${process.env.REDIS_BULL_PREFIX}:devrelay-notifications`;

  async function cleanup() {
    const projects = await projectModel.find({ slug: SLUG });
    for (const p of projects) await app.get(ProjectsService).delete(p._id.toString());
    const integrations = await integrationModel.find({ name: { $regex: `^${PREFIX}` } });
    for (const i of integrations) await app.get(IntegrationsService).delete(i._id.toString());
  }

  beforeAll(async () => {
    webhook = await startWebhookServer({
      down: (_req, res) => res.writeHead(503).end(),
      gone: (_req, res) => res.writeHead(404).end(),
    });
    app = await createTestApp({ PROVIDER_TIMEOUT_MS: '1000' });
    redis = app.get(RedisService).getClient();
    queue = app.get(DeliveryQueue);
    connection = app.get(getConnectionToken());
    projectModel = app.get(getModelToken(Project.name));
    integrationModel = app.get(getModelToken(Integration.name));

    await cleanup();
    await queue.queue.drain(true);

    const { project, rawApiKey } = await app
      .get(ProjectsService)
      .create({ name: `${PREFIX}Project`, slug: SLUG });
    projectId = project._id.toString();

    const integrations = app.get(IntegrationsService);
    const mk = async (name: string, provider: 'discord' | 'slack', path: string) =>
      (
        await integrations.create({
          name: PREFIX + name,
          provider,
          webhookUrl: `${webhook.baseUrl}/${path}`,
          projectIds: [projectId],
        })
      )._id.toString();

    const ok1 = await mk('OK Discord', 'discord', 'ok-discord');
    const ok2 = await mk('OK Slack', 'slack', 'ok-slack');
    const down = await mk('Down', 'discord', 'down/target');
    const gone = await mk('Gone', 'slack', 'gone/target');

    const type = await app
      .get(NotificationTypesService)
      .create(projectId, { key: 'audit.event', name: 'Audit event' });
    for (const id of [ok1, ok2, down, gone]) {
      await app.get(RoutingService).setRoute(projectId, type._id.toString(), id, true);
    }

    // One Notification → 4 Deliveries: 2 succeed, 1 exhausts retries, 1 is unrecoverable
    const res = await request(app.getHttpServer())
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${rawApiKey}`)
      .send({
        type: 'audit.event',
        title: `Title ${marker}`,
        message: `Message body ${marker}`,
        priority: 'critical',
        metadata: { secretish: marker },
      });
    expect(res.status).toBe(202);
    expect(res.body.queued).toBe(4);

    await waitFor(
      () =>
        webhook.receivedAt('/ok-discord').length === 1 &&
        webhook.receivedAt('/ok-slack').length === 1 &&
        webhook.receivedAt('/gone').length === 1 &&
        webhook.receivedAt('/down').length === 3,
      { timeoutMs: 20000, intervalMs: 100 },
    );
    await waitFor(async () => {
      const c = await queue.queue.getJobCounts(
        'waiting', 'prioritized', 'active', 'delayed', 'completed', 'failed',
      );
      return Object.values(c).every((n) => n === 0);
    });
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await webhook.close();
  }, LONG);

  it('really delivered the Notification content to the providers', () => {
    expect(JSON.stringify(webhook.receivedAt('/ok-discord')[0].body)).toContain(marker);
    expect(JSON.stringify(webhook.receivedAt('/ok-slack')[0].body)).toContain(marker);
  });

  it('retried the transient failure exactly 3 times and the 4xx exactly once', () => {
    expect(webhook.receivedAt('/down')).toHaveLength(3);
    expect(webhook.receivedAt('/gone')).toHaveLength(1);
  });

  it('(a) MongoDB contains only the allowed collections', async () => {
    const names = (await connection.db!.listCollections().toArray())
      .map((c) => c.name)
      .filter((n) => !n.startsWith('system.'))
      .sort();
    expect(names).toEqual(ALLOWED_COLLECTIONS);
  });

  it('(b) no Notification payload string exists anywhere in MongoDB', async () => {
    for (const name of ALLOWED_COLLECTIONS) {
      const docs = await connection.db!.collection(name).find({}).toArray();
      expect(JSON.stringify(docs)).not.toContain(marker);
    }
  });

  it('(c) completed, exhausted and unrecoverable jobs are absent from Redis', async () => {
    const counts = await queue.queue.getJobCounts(
      'waiting', 'prioritized', 'active', 'delayed', 'completed', 'failed',
    );
    expect(counts).toMatchObject({
      waiting: 0, prioritized: 0, active: 0, delayed: 0, completed: 0, failed: 0,
    });
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);

    const jobKeys = (await redis.keys(`${bullPrefix()}:*`)).filter((k) =>
      /:\d+(:logs|:lock)?$/.test(k),
    );
    expect(jobKeys).toEqual([]);

    expect(await redisContains(redis, marker)).toEqual([]);
  });
});
