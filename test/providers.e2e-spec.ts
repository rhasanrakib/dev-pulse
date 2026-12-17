import 'dotenv/config';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../src/modules/app.module';
import { configureApp } from '../src/bootstrap-app';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';
import { ProviderRegistry } from '../src/modules/providers/provider-registry.service';

const NAME_PREFIX = 'E2E Provider ';
const PROJECT_SLUG = 'e2e-providers-owner';
const SECRET = 'webhook-secret-token-e2e-7f3a';
const PROVIDER_TIMEOUT_MS = 1000;

interface ReceivedRequest {
  path: string;
  contentType?: string;
  body: any;
}

/**
 * Stand-in for Discord/Slack. Behaviour is chosen by the first path segment;
 * every webhook path also carries SECRET so tests can assert it never leaks.
 */
function startWebhookServer() {
  const received: ReceivedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = req.url || '';
      received.push({
        path,
        contentType: req.headers['content-type'],
        body: raw ? JSON.parse(raw) : undefined,
      });

      const mode = path.split('/')[1];
      switch (mode) {
        case 'discord-ok':
          res.writeHead(204).end();
          break;
        case 'slack-ok':
          res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
          break;
        case 'rate-limited':
          res.writeHead(429, { 'Retry-After': '120' }).end();
          break;
        case 'not-found':
          res.writeHead(404).end('{"message":"Unknown Webhook"}');
          break;
        case 'server-error':
          res.writeHead(503).end();
          break;
        case 'redirect':
          res.writeHead(302, { Location: 'http://169.254.169.254/' }).end();
          break;
        case 'hang':
          // never respond; the Provider timeout must fire
          break;
        default:
          res.writeHead(500).end();
      }
    });
  });

  return new Promise<{
    server: http.Server;
    baseUrl: string;
    received: ReceivedRequest[];
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, received });
    });
  });
}

async function closedPortUrl(): Promise<string> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return `http://127.0.0.1:${port}/unreachable/${SECRET}`;
}

describe('Discord & Slack Providers with synchronous Integration testing (E2E)', () => {
  let app: NestExpressApplication;
  let integrationModel: Model<IntegrationDocument>;
  let registry: ProviderRegistry;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf: string;
  let projectId: string;

  async function deleteTestProject() {
    const projects = app.get(ProjectsService);
    const existing = await projects.findBySlug(PROJECT_SLUG);
    if (existing) await projects.delete(existing._id.toString());
  }

  const url = (mode: string) => `${webhook.baseUrl}/${mode}/${SECRET}`;

  async function createIntegration(
    name: string,
    provider: 'discord' | 'slack',
    webhookUrl: string,
    extra: Record<string, string> = {},
  ): Promise<string> {
    const res = await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: NAME_PREFIX + name,
        provider,
        webhookUrl,
        projectIds: [projectId],
        ...extra,
        _csrf: adminCsrf,
      });
    expect(res.status).toBe(302);
    const doc = await integrationModel
      .findOne({ name: NAME_PREFIX + name })
      .exec();
    expect(doc).not.toBeNull();
    return doc!._id.toString();
  }

  /** Clicks "Test integration" and returns the rendered show page. */
  async function runAdminTest(id: string) {
    const post = await adminAgent
      .post(`/admin/integrations/${id}/test`)
      .type('form')
      .send({ _csrf: adminCsrf });
    expect(post.status).toBe(302);
    expect(post.headers.location).toBe(`/admin/integrations/${id}`);
    const page = await adminAgent.get(post.headers.location);
    expect(page.status).toBe(200);
    return page.text;
  }

  function expectNoLeak(html: string) {
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain(webhook.baseUrl);
  }

  beforeAll(async () => {
    process.env.PROVIDER_TIMEOUT_MS = String(PROVIDER_TIMEOUT_MS);
    webhook = await startWebhookServer();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    configureApp(app);

    integrationModel = app.get<Model<IntegrationDocument>>(
      getModelToken(Integration.name),
    );
    registry = app.get(ProviderRegistry);

    const rateLimiter = app.get(AdminRateLimiterService);
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
      await rateLimiter.reset(ip);
    }
    await integrationModel.deleteMany({ name: { $regex: `^${NAME_PREFIX}` } });

    await app.init();

    await deleteTestProject();
    projectId = (
      await app.get(ProjectsService).create({
        name: 'E2E Providers Owner',
        slug: PROJECT_SLUG,
      })
    ).project._id.toString();

    adminAgent = request.agent(app.getHttpServer());
    const loginPage = await adminAgent.get('/admin/login');
    adminCsrf =
      loginPage.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1] || '';
    const loginRes = await adminAgent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password:
          process.env.ADMIN_BOOTSTRAP_PASSWORD || 'DevRelayAdminPassword2026!',
        _csrf: adminCsrf,
      });
    expect(loginRes.status).toBe(302);
    const dash = await adminAgent.get('/admin/dashboard');
    adminCsrf =
      dash.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1] || adminCsrf;
  });

  afterAll(async () => {
    await integrationModel.deleteMany({ name: { $regex: `^${NAME_PREFIX}` } });
    await deleteTestProject();
    await app.close();
    webhook.server.closeAllConnections();
    await new Promise<void>((r) => webhook.server.close(() => r()));
  });

  beforeEach(() => {
    webhook.received.length = 0;
  });

  describe('admin Test integration', () => {
    it('sends a Discord embed synchronously and flashes pass with the HTTP status', async () => {
      const id = await createIntegration('Discord OK', 'discord', url('discord-ok'), {
        username: 'RelayBot',
        avatarUrl: 'https://cdn.example.com/bot.png',
      });

      const html = await runAdminTest(id);

      expect(html).toContain('Test passed: provider responded HTTP 204.');
      expectNoLeak(html);

      expect(webhook.received).toHaveLength(1);
      const { body, contentType } = webhook.received[0];
      expect(contentType).toContain('application/json');
      expect(body.username).toBe('RelayBot');
      expect(body.avatar_url).toBe('https://cdn.example.com/bot.png');
      expect(body.allowed_mentions).toEqual({ parse: [] });
      expect(body.embeds[0].title).toBe('DevRelay test notification');
      expect(body.embeds[0].fields.map((f: any) => f.name)).toEqual(
        expect.arrayContaining(['Project', 'Type', 'Priority', 'source']),
      );
    });

    it('sends a Slack Block Kit payload synchronously and flashes pass', async () => {
      const id = await createIntegration('Slack OK', 'slack', url('slack-ok'));

      const html = await runAdminTest(id);

      expect(html).toContain('Test passed: provider responded HTTP 200.');
      expectNoLeak(html);
      expect(webhook.received).toHaveLength(1);
      const { body } = webhook.received[0];
      expect(body.blocks[0]).toMatchObject({
        type: 'header',
        text: { text: 'DevRelay test notification' },
      });
      expect(typeof body.text).toBe('string');
    });

    it('sends the Slack bot identity (username + emoji) set on the Integration', async () => {
      const id = await createIntegration('Slack Bot', 'slack', url('slack-ok'), {
        slackUsername: 'Deploy Bot',
        slackIconEmoji: 'rocket',
        // Discord fields on a Slack Integration are ignored
        username: 'Ignored Discord Name',
        avatarUrl: 'https://cdn.example.com/ignored.png',
      });

      const doc = await integrationModel.findById(id).lean();
      expect(doc!.config).toEqual({ username: 'Deploy Bot', iconEmoji: ':rocket:' });

      const page = await adminAgent.get(`/admin/integrations/${id}`);
      expect(page.text).toContain('id="slack-bot-identity"');
      expect(page.text).toContain(':rocket:');

      await runAdminTest(id);
      const { body } = webhook.received[0];
      expect(body.username).toBe('Deploy Bot');
      expect(body.icon_emoji).toBe(':rocket:');
      expect(body).not.toHaveProperty('icon_url');
      expect(body).not.toHaveProperty('avatar_url');
    });

    it('sends a Slack icon URL and edits the Slack bot identity', async () => {
      const id = await createIntegration('Slack Icon', 'slack', url('slack-ok'), {
        slackIconUrl: 'https://cdn.example.com/slack.png',
      });
      await runAdminTest(id);
      expect(webhook.received[0].body.icon_url).toBe('https://cdn.example.com/slack.png');

      const edit = await adminAgent.get(`/admin/integrations/${id}/edit`);
      expect(edit.text).toContain('name="slackIconUrl"');
      expect(edit.text).not.toContain('name="avatarUrl"');

      const res = await adminAgent
        .post(`/admin/integrations/${id}`)
        .type('form')
        .send({
          name: NAME_PREFIX + 'Slack Icon',
          projectIds: [projectId],
          slackUsername: 'Renamed Bot',
          slackIconUrl: '',
          slackIconEmoji: ':bell:',
          _csrf: adminCsrf,
        });
      expect(res.status).toBe(302);
      const doc = await integrationModel.findById(id).lean();
      expect(doc!.config).toEqual({ username: 'Renamed Bot', iconEmoji: ':bell:' });
    });

    it.each([
      ['an invalid emoji', { slackIconEmoji: '<!channel>' }, 'Slack icon emoji must be an emoji name'],
      [
        'both an icon URL and an emoji',
        { slackIconUrl: 'https://cdn.example.com/a.png', slackIconEmoji: 'rocket' },
        'not both',
      ],
      ['a non-http icon URL', { slackIconUrl: 'javascript:alert(1)' }, 'Invalid Slack icon URL'],
    ])('rejects a Slack Integration with %s', async (_label, extra, message) => {
      const name = NAME_PREFIX + `Slack Invalid ${_label}`;
      const res = await adminAgent
        .post('/admin/integrations')
        .type('form')
        .send({
          name,
          provider: 'slack',
          webhookUrl: url('slack-ok'),
          projectIds: [projectId],
          ...extra,
          _csrf: adminCsrf,
        });
      expect(res.headers.location).toBe('/admin/integrations/new');
      const page = await adminAgent.get('/admin/integrations/new');
      expect(page.text).toContain(message);
      expect(await integrationModel.countDocuments({ name })).toBe(0);
    });

    it('renders a bot identity section per Provider on the new Integration form', async () => {
      const page = await adminAgent.get('/admin/integrations/new');
      expect(page.text).toContain('data-provider-fields="discord"');
      expect(page.text).toContain('data-provider-fields="slack"');
      expect(page.text).toContain('<script src="/js/provider-fields.js"></script>');
      const js = await adminAgent.get('/js/provider-fields.js');
      expect(js.status).toBe(200);
    });

    it('still tests a disabled Integration so admins can verify before enabling', async () => {
      const id = await createIntegration('Disabled', 'discord', url('discord-ok'));
      await integrationModel.updateOne({ _id: id }, { enabled: false });

      const html = await runAdminTest(id);
      expect(html).toContain('Test passed');
      expect(webhook.received).toHaveLength(1);
    });

    it.each([
      ['not-found', 'Test failed: Provider rejected the request (HTTP 404).'],
      [
        'rate-limited',
        'Test failed: Rate limited by provider (HTTP 429), retry after 60s.',
      ],
      ['server-error', 'Test failed: Transient provider error (HTTP 503).'],
      ['redirect', 'Test failed: Provider rejected the request (HTTP 302).'],
    ])('flashes sanitized failure for %s', async (mode, expected) => {
      const id = await createIntegration(`Fail ${mode}`, 'discord', url(mode));
      const html = await runAdminTest(id);
      expect(html).toContain(expected);
      expectNoLeak(html);
    });

    it('flashes a timeout failure once the Provider timeout elapses', async () => {
      const id = await createIntegration('Hang', 'slack', url('hang'));

      const started = Date.now();
      const html = await runAdminTest(id);
      const elapsed = Date.now() - started;

      expect(html).toContain(
        `Test failed: Provider request timed out after ${PROVIDER_TIMEOUT_MS}ms.`,
      );
      expectNoLeak(html);
      expect(elapsed).toBeGreaterThanOrEqual(PROVIDER_TIMEOUT_MS - 50);
      expect(elapsed).toBeLessThan(PROVIDER_TIMEOUT_MS + 3000);
    });

    it('flashes a network failure without leaking the URL', async () => {
      const id = await createIntegration('Unreachable', 'discord', await closedPortUrl());
      const html = await runAdminTest(id);
      expect(html).toContain('Test failed: Network error contacting provider');
      expect(html).not.toContain(SECRET);
    });

    it('rejects a Test without a CSRF token and sends nothing', async () => {
      const id = await createIntegration('CSRF', 'discord', url('discord-ok'));
      const res = await adminAgent
        .post(`/admin/integrations/${id}/test`)
        .type('form')
        .send({});
      expect(res.status).toBe(403);
      expect(webhook.received).toHaveLength(0);
    });

    it('redirects to the list with an error for an unknown Integration', async () => {
      const res = await adminAgent
        .post('/admin/integrations/000000000000000000000000/test')
        .type('form')
        .send({ _csrf: adminCsrf });
      expect(res.headers.location).toBe('/admin/integrations');
      const list = await adminAgent.get('/admin/integrations');
      expect(list.text).toContain('Integration not found.');
    });
  });

  describe('ProviderRegistry outbound classification', () => {
    const payload = {
      title: 'Classification probe',
      message: 'm'.repeat(4000),
      priority: 'critical' as const,
      projectName: 'probe',
      notificationType: 'probe.run',
      metadata: { attempt: 1 },
    };

    it('resolves Discord and Slack Providers by name', () => {
      expect(registry.get('discord').providerName).toBe('discord');
      expect(registry.get('slack').providerName).toBe('slack');
      expect(() => registry.get('teams')).toThrow('Unsupported provider');
    });

    it.each([
      ['discord-ok', { outcome: 'success', success: true, retryable: false, statusCode: 204 }],
      ['rate-limited', { outcome: 'rate_limited', retryable: true, statusCode: 429, retryAfterSeconds: 60 }],
      ['not-found', { outcome: 'permanent', retryable: false, statusCode: 404 }],
      ['server-error', { outcome: 'transient', retryable: true, statusCode: 503 }],
      ['hang', { outcome: 'transient', retryable: true }],
    ])('classifies %s', async (mode, expected) => {
      const result = await registry.get('slack').send(url(mode), payload);
      expect(result).toMatchObject(expected);
      expect(JSON.stringify(result)).not.toContain(SECRET);
    });

    it('delivers a 4,000-char Slack message as multiple ≤3,000-char sections', async () => {
      await registry.get('slack').send(url('slack-ok'), payload);
      const { body } = webhook.received[0];
      const textSections = body.blocks.filter(
        (b: any) => b.type === 'section' && b.text,
      );
      expect(textSections).toHaveLength(2);
      for (const s of textSections) {
        expect(s.text.text.length).toBeLessThanOrEqual(3000);
      }
      expect(textSections.map((s: any) => s.text.text).join('')).toBe(
        payload.message,
      );
    });
  });
});
