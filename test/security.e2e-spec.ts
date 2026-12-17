import crypto from 'node:crypto';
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
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import { DeliveryQueue } from '../src/modules/queue/delivery-queue.service';

const SLUG = 'e2e-security';
const PREFIX = 'E2E Security ';
const LONG = 40000;

describe('Security regressions: CSP, secret exposure, payload logging (E2E)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let projectModel: Model<ProjectDocument>;
  let integrationModel: Model<IntegrationDocument>;

  const webhookSecret = `whsec-${crypto.randomBytes(8).toString('hex')}`;
  const marker = `PAYLOAD-${crypto.randomBytes(8).toString('hex')}`;
  let rawApiKey = '';
  let projectId = '';
  const integrationIds: string[] = [];

  // Capture everything the app writes to stdout/stderr (Nest Logger output).
  let captured = '';
  const originalStdout = process.stdout.write.bind(process.stdout);
  const originalStderr = process.stderr.write.bind(process.stderr);

  async function cleanup() {
    for (const p of await projectModel.find({ slug: SLUG })) {
      await app.get(ProjectsService).delete(p._id.toString());
    }
    for (const i of await integrationModel.find({ name: { $regex: `^${PREFIX}` } })) {
      await app.get(IntegrationsService).delete(i._id.toString());
    }
  }

  beforeAll(async () => {
    (process.stdout as any).write = (chunk: any, ...rest: any[]) => {
      captured += String(chunk);
      return originalStdout(chunk, ...rest);
    };
    (process.stderr as any).write = (chunk: any, ...rest: any[]) => {
      captured += String(chunk);
      return originalStderr(chunk, ...rest);
    };

    webhook = await startWebhookServer({
      down: (_req, res) => res.writeHead(503).end(),
      gone: (_req, res) => res.writeHead(404).end(),
    });
    app = await createTestApp({ PROVIDER_TIMEOUT_MS: '1000' }, { realLogger: true });
    ({ agent, csrf } = await loginAdmin(app));
    projectModel = app.get(getModelToken(Project.name));
    integrationModel = app.get(getModelToken(Integration.name));
    await cleanup();
    await app.get(DeliveryQueue).queue.drain(true);

    // Project via the admin UI: the raw key appears once, in the flash banner
    const created = await agent
      .post('/admin/projects')
      .type('form')
      .send({ name: `${PREFIX}Project`, slug: SLUG, _csrf: csrf });
    expect(created.status).toBe(302);
    const firstView = await agent.get(created.headers.location);
    rawApiKey = firstView.text.match(/dr_live_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)?.[0] ?? '';
    expect(rawApiKey).not.toBe('');
    projectId = created.headers.location.split('/').pop()!;

    // Integrations via the admin UI with secret-bearing webhook URLs
    for (const [name, provider, path] of [
      ['OK', 'discord', 'ok'],
      ['Down', 'slack', 'down'],
      ['Gone', 'discord', 'gone'],
    ] as const) {
      await agent
        .post('/admin/integrations')
        .type('form')
        .send({
          name: PREFIX + name,
          provider,
          webhookUrl: `${webhook.baseUrl}/${path}/${webhookSecret}`,
          projectIds: [projectId],
          _csrf: csrf,
        });
      const doc = await integrationModel.findOne({ name: PREFIX + name });
      integrationIds.push(doc!._id.toString());
    }

    // Register a type through the public API and route it everywhere
    const reg = await request(app.getHttpServer())
      .post('/api/v1/notification-types')
      .set('Authorization', `Bearer ${rawApiKey}`)
      .send({ key: 'sec.event', name: 'Security event' });
    expect(reg.status).toBe(201);
    for (const id of integrationIds) {
      await app.get(RoutingService).setRoute(projectId, reg.body.id, id, true);
    }

    // Exercise success, transient-retry and permanent-failure paths
    const sent = await request(app.getHttpServer())
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${rawApiKey}`)
      .send({
        type: 'sec.event',
        title: `T ${marker}`,
        message: `M ${marker}`,
        metadata: { detail: marker },
      });
    expect(sent.body.queued).toBe(3);
    await waitFor(
      () =>
        webhook.receivedAt('/ok').length === 1 &&
        webhook.receivedAt('/gone').length === 1 &&
        webhook.receivedAt('/down').length >= 2,
      { timeoutMs: 15000 },
    );

    // Synchronous admin test against a failing Integration
    await agent
      .post(`/admin/integrations/${integrationIds[2]}/test`)
      .type('form')
      .send({ _csrf: csrf });

    // A failed admin login (password must never be logged)
    await request(app.getHttpServer())
      .post('/admin/login')
      .type('form')
      .send({ email: 'e2e-owner@example.test', password: `wrong-${marker}` });
  }, LONG);

  afterAll(async () => {
    (process.stdout as any).write = originalStdout;
    (process.stderr as any).write = originalStderr;
    await app.get(DeliveryQueue).queue.drain(true);
    await cleanup();
    await app.close();
    await webhook.close();
  }, LONG);

  describe('Helmet CSP', () => {
    it.each(['/admin/login', '/admin/dashboard', '/health'])(
      'sends a strict CSP on %s',
      async (path) => {
        const res = await agent.get(path);
        const csp = res.headers['content-security-policy'];
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain("script-src 'self'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).not.toContain('unsafe-inline');
        expect(csp).not.toContain('unsafe-eval');
      },
    );

    it('renders no inline scripts or inline event handlers on any admin page', async () => {
      const pages = [
        '/admin/dashboard',
        '/admin/projects',
        `/admin/projects/${projectId}`,
        `/admin/projects/${projectId}/edit`,
        '/admin/projects/new',
        '/admin/integrations',
        `/admin/integrations/${integrationIds[0]}`,
        `/admin/integrations/${integrationIds[0]}/edit`,
        '/admin/integrations/new',
        `/admin/routing?projectId=${projectId}`,
        '/admin/queue',
        '/admin/settings',
      ];
      const login = await request(app.getHttpServer()).get('/admin/login');
      for (const html of [login.text, ...(await Promise.all(pages.map((p) => agent.get(p)))).map((r) => r.text)]) {
        expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
        expect(html).not.toMatch(/\son[a-z]+\s*=/i);
        expect(html).not.toMatch(/javascript:/i);
      }
    });
  });

  describe('secret exposure', () => {
    it('keeps the raw API key out of later pages and stores it only as an HMAC plus ciphertext (ADR 0007)', async () => {
      const secondView = await agent.get(`/admin/projects/${projectId}`);
      expect(secondView.text).not.toContain(rawApiKey);

      const secretPart = rawApiKey.split('.')[1];
      const doc = await projectModel.findById(projectId).select('+apiKeyEncrypted').lean();
      expect(doc?.apiKeyEncrypted).toBeTruthy();
      expect(JSON.stringify(doc)).not.toContain(secretPart);

      // The admin can fetch it again, but only with a session and the CSRF token
      const revealed = await agent
        .post(`/admin/projects/${projectId}/api-key`)
        .type('form')
        .send({ _csrf: csrf });
      expect(revealed.body).toEqual({ apiKey: rawApiKey });
      expect(revealed.headers['cache-control']).toBe('no-store');
      const forged = await agent.post(`/admin/projects/${projectId}/api-key`).type('form').send({});
      expect(forged.status).toBe(403);
      expect(forged.text).not.toContain(secretPart);

      const list = await request(app.getHttpServer())
        .get('/api/v1/notification-types')
        .set('Authorization', `Bearer ${rawApiKey}`);
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toMatch(/apiKey/i);
    });

    it('never renders decrypted webhook credentials', async () => {
      const pages = [
        '/admin/dashboard',
        '/admin/integrations',
        `/admin/integrations/${integrationIds[0]}`,
        `/admin/integrations/${integrationIds[0]}/edit`,
        `/admin/integrations/${integrationIds[2]}`,
        `/admin/routing?projectId=${projectId}`,
        '/admin/settings',
      ];
      for (const p of pages) {
        const res = await agent.get(p);
        expect(res.text).not.toContain(webhookSecret);
        expect(res.text).not.toContain(webhook.baseUrl);
      }
      const health = await request(app.getHttpServer()).get('/health');
      expect(Object.keys(health.body).sort()).toEqual(['services', 'status']);
    });
  });

  describe('logging', () => {
    it('captured real log output for the flows above', () => {
      expect(captured).toMatch(/Delivery \S+ to integration \S+ (will retry|failed permanently)/);
    });

    it('never logs webhook URLs, raw API keys, passwords, or Notification payloads', () => {
      expect(captured).not.toContain(webhookSecret);
      expect(captured).not.toContain(webhook.baseUrl);
      expect(captured).not.toContain(rawApiKey);
      expect(captured).not.toContain(rawApiKey.split('.')[1]);
      expect(captured).not.toContain(marker);
      expect(captured).not.toContain(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
      expect(captured).not.toContain('e2e owner correct horse battery');
    });
  });
});
