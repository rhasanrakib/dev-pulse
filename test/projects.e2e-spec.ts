import 'dotenv/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../src/modules/app.module';
import { RedisService } from '../src/modules/redis/redis.service';
import { configureApp } from '../src/bootstrap-app';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import { ConfigCacheService } from '../src/modules/cache/config-cache.service';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { loginAdmin } from './support/test-app';

/** Reverses EJS's `<%= %>` escaping. */
function unescapeHtml(html: string): string {
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

describe('Projects & API Keys & IP Guard (E2E)', () => {
  let app: NestExpressApplication;
  let redisService: RedisService;
  let projectModel: Model<ProjectDocument>;
  let configCache: ConfigCacheService;
  let adminAgent: any;
  let adminCsrf: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    configureApp(app);

    redisService = app.get(RedisService);
    projectModel = app.get<Model<ProjectDocument>>(getModelToken(Project.name));
    configCache = app.get(ConfigCacheService);

    const rateLimiter = app.get(AdminRateLimiterService);
    await rateLimiter.reset('127.0.0.1');
    await rateLimiter.reset('::ffff:127.0.0.1');
    await rateLimiter.reset('::1');

    // Clean any leftover test projects
    await projectModel.deleteMany({
      slug: { $in: ['billing-svc-test', 'revoked-one', 'revoked-two', 'discord-bot-svc', 'curl-example-svc'] },
    });

    await app.init();

    // Authenticate admin session
    ({ agent: adminAgent, csrf: adminCsrf } = await loginAdmin(app as any));
  });

  afterAll(async () => {
    redisService.setFaultInjected(false);
    await projectModel.deleteMany({
      slug: { $in: ['billing-svc-test', 'revoked-one', 'revoked-two', 'discord-bot-svc', 'curl-example-svc'] },
    });
    await app.close();
  });

  it('redirects unauthenticated users trying to access /projects', async () => {
    const res = await request(app.getHttpServer()).get('/projects');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  it('rejects malformed IP/CIDR entries on project creation', async () => {
    const res = await adminAgent
      .post('/projects')
      .type('form')
      .send({
        name: 'Bad IP Service',
        slug: 'bad-ip-svc',
        allowedIps: '999.999.999.999/24',
        _csrf: adminCsrf,
      });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/projects/new');

    const newPage = await adminAgent.get('/projects/new');
    expect(newPage.text).toContain('Invalid IP address or CIDR range');
  });

  it('has no Discord bot identity: it is configured on Integrations only', async () => {
    const form = await adminAgent.get('/projects/new');
    expect(form.text).not.toContain('name="discordUsername"');
    expect(form.text).not.toContain('name="discordAvatarUrl"');

    const created = await adminAgent
      .post('/projects')
      .type('form')
      .send({
        name: 'Bot Fields Service',
        slug: 'discord-bot-svc',
        discordUsername: 'Payments Bot',
        discordAvatarUrl: 'https://cdn.example.com/pay.png',
        _csrf: adminCsrf,
      });
    expect(created.status).toBe(302);
    const doc = await projectModel.findOne({ slug: 'discord-bot-svc' }).lean();
    expect(doc).not.toHaveProperty('discordUsername');
    expect(doc).not.toHaveProperty('discordAvatarUrl');

    const show = await adminAgent.get(`/projects/${doc!._id}`);
    expect(show.text).not.toMatch(/Discord bot|Payments Bot|project-discord-username/i);
    const edit = await adminAgent.get(`/projects/${doc!._id}/edit`);
    expect(edit.text).not.toContain('name="discordUsername"');
  });

  it('shows a working curl for each Notification Type on the Project page', async () => {
    const { project, rawApiKey } = await app
      .get(ProjectsService)
      .create({ name: 'Curl Example Service', slug: 'curl-example-svc' });
    const id = project._id.toString();
    const types = app.get(NotificationTypesService);
    const deploy = await types.create(id, { key: 'deploy.done', name: "Deploy's done" });
    const alert = await types.create(id, { key: 'alert.cpu', name: 'CPU alert' });

    try {
      const page = await adminAgent.get(`/projects/${id}?tab=notifications`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Send Notifications (curl)');
      for (const t of [deploy, alert]) {
        expect(page.text).toContain(`href="#curl-${t._id}"`);
        expect(page.text).toContain(`<div id="curl-${t._id}"`);
        expect(page.text).toContain(`data-copy-target="#curl-code-${t._id}"`);
      }
      // Visible without any click: no collapsed containers
      expect(page.text).not.toContain('class="collapse"');
      expect(page.text).toContain('<script src="/js/copy.js"></script>');

      // Run the exact command from the page against a live server
      const shown = page.text.match(
        new RegExp(`<code id="curl-code-${deploy._id}"[^>]*>([\\s\\S]*?)</code>`),
      )![1];
      const curl = unescapeHtml(shown);
      expect(curl).toContain('/api/v1/notifications');

      const server = await app.listen(0, '127.0.0.1');
      const { port } = server.address() as AddressInfo;
      const runnable = curl.replace(
        /'https?:\/\/[^']+\/api\/v1\/notifications'/,
        `'http://127.0.0.1:${port}/api/v1/notifications'`,
      );
      // Async: the server answering this request runs in this same process
      const { stdout: out } = await promisify(execFile)(
        'sh',
        ['-c', `${runnable} -s -m 10 -w ' %{http_code}'`],
        { encoding: 'utf8', env: { ...process.env, DEVRELAY_API_KEY: rawApiKey } },
      );
      // Registered and enabled, no Routes yet → accepted with nothing queued
      expect(out).toMatch(/"status":"accepted","queued":0.* 202$/);
    } finally {
      await app.get(ProjectsService).delete(id);
    }
  });

  it('groups Notification Types by key prefix on the Project page', async () => {
    const { project } = await app
      .get(ProjectsService)
      .create({ name: 'Grouped Types Service', slug: 'grouped-types-svc' });
    const id = project._id.toString();
    const types = app.get(NotificationTypesService);
    await types.create(id, { key: 'deploy.success', name: 'Deploy ok' });
    await types.create(id, { key: 'deploy.failed', name: 'Deploy failed' });
    await types.create(id, { key: 'heartbeat', name: 'Heartbeat' });
    await types.findOrCreateByKey(id, 'billing.refund');

    try {
      const page = await adminAgent.get(`/projects/${id}?tab=notifications`);
      expect(page.status).toBe(200);
      expect(page.text).toMatch(/4 types · 3 groups/);

      const order = [...page.text.matchAll(/data-type-group="([^"]+)"/g)].map((m) => m[1]);
      expect(order).toEqual(['billing', 'deploy', 'other']);

      const deploySection = page.text.slice(
        page.text.indexOf('data-type-group="deploy"'),
        page.text.indexOf('data-type-group="other"'),
      );
      expect(deploySection.indexOf('deploy.failed')).toBeLessThan(
        deploySection.indexOf('deploy.success'),
      );

      const billingSection = page.text.slice(
        page.text.indexOf('data-type-group="billing"'),
        page.text.indexOf('data-type-group="deploy"'),
      );
      expect(billingSection).toContain('>auto</span>');
      expect(deploySection).not.toContain('>auto</span>');
    } finally {
      await app.get(ProjectsService).delete(id);
    }
  });

  describe('copying the full API key later', () => {
    const revealUrl = (id: unknown) => `/projects/${id}/api-key`;

    it('keeps the key out of the page and hands it out on a CSRF POST, never cached', async () => {
      const { project, rawApiKey } = await app
        .get(ProjectsService)
        .create({ name: 'Copy Key Service', slug: 'copy-key-svc' });
      try {
        const page = await adminAgent.get(`/projects/${project._id}?tab=notifications`);
        expect(page.text).not.toContain(rawApiKey);
        expect(page.text).toContain('id="api-key-value"');
        expect(page.text).toContain(`data-api-key="${revealUrl(project._id)}"`);
        expect(page.text).toContain(`dr_live_${project.apiKeyId}.••••••••`);
        expect(page.text).toContain('data-api-key-copy');
        expect(page.text).toContain('<script src="/js/api-key.js"></script>');
        expect(page.text).not.toContain('id="api-key-not-kept"');

        const res = await adminAgent
          .post(revealUrl(project._id))
          .type('form')
          .send({ _csrf: adminCsrf });
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ apiKey: rawApiKey });

        // Still the same key on a later visit
        const again = await adminAgent
          .post(revealUrl(project._id))
          .set('X-CSRF-Token', adminCsrf);
        expect(again.body).toEqual({ apiKey: rawApiKey });

        const noCsrf = await adminAgent.post(revealUrl(project._id)).type('form').send({});
        expect(noCsrf.status).toBe(403);
        expect(noCsrf.text).not.toContain(rawApiKey);

        const anonymous = await request(app.getHttpServer())
          .post(revealUrl(project._id))
          .type('form')
          .send({ _csrf: adminCsrf });
        expect(anonymous.status).toBe(302);
        expect(anonymous.headers.location).toBe('/login');

        const stored = await projectModel.findById(project._id).select('+apiKeyEncrypted').lean();
        expect(stored?.apiKeyEncrypted).toBeTruthy();
        expect(stored?.apiKeyEncrypted).not.toContain(rawApiKey.split('.')[1]);
        // Ordinary reads never carry it
        const plain = await projectModel.findById(project._id).lean();
        expect(plain).not.toHaveProperty('apiKeyEncrypted');
      } finally {
        await app.get(ProjectsService).delete(project._id.toString());
      }
    });

    it('hands out the new key after rotate and regenerate, and nothing after revoke', async () => {
      const service = app.get(ProjectsService);
      const { project } = await service.create({ name: 'Rotate Copy', slug: 'rotate-copy-svc' });
      const id = project._id.toString();
      try {
        const { rawApiKey: rotated } = await service.rotateApiKey(id);
        expect((await adminAgent.post(revealUrl(id)).set('X-CSRF-Token', adminCsrf)).body).toEqual({
          apiKey: rotated,
        });

        await service.revokeApiKey(id);
        const revoked = await adminAgent.post(revealUrl(id)).set('X-CSRF-Token', adminCsrf);
        expect(revoked.status).toBe(409);
        expect(revoked.body.message).toMatch(/no API key/);
        const stored = await projectModel.findById(id).select('+apiKeyEncrypted').lean();
        expect(stored?.apiKeyEncrypted).toBeNull();

        const { rawApiKey: regenerated } = await service.regenerateApiKey(id);
        expect((await adminAgent.post(revealUrl(id)).set('X-CSRF-Token', adminCsrf)).body).toEqual({
          apiKey: regenerated,
        });
      } finally {
        await service.delete(id);
      }
    });

    it('explains a key made before keys were kept, until it is rotated once', async () => {
      const service = app.get(ProjectsService);
      const { project } = await service.create({ name: 'Legacy Key', slug: 'legacy-key-svc' });
      const id = project._id.toString();
      try {
        await projectModel.updateOne({ _id: id }, { $set: { apiKeyEncrypted: null } });

        const page = await adminAgent.get(`/projects/${id}?tab=notifications`);
        expect(page.text).toContain('id="api-key-not-kept"');
        expect(page.text).toContain(`<span id="active-key-id">dr_live_${project.apiKeyId}</span>...`);
        expect(page.text).not.toContain('id="api-key-value"');

        const res = await adminAgent.post(revealUrl(id)).set('X-CSRF-Token', adminCsrf);
        expect(res.status).toBe(409);
        expect(res.body.message).toMatch(/Rotate it once/);

        const { rawApiKey } = await service.rotateApiKey(id);
        const after = await adminAgent.post(revealUrl(id)).set('X-CSRF-Token', adminCsrf);
        expect(after.body).toEqual({ apiKey: rawApiKey });
      } finally {
        await service.delete(id);
      }
    });

    it('returns 404 for an unknown Project', async () => {
      const res = await adminAgent
        .post(revealUrl('0123456789abcdef01234567'))
        .set('X-CSRF-Token', adminCsrf);
      expect(res.status).toBe(404);
      const bad = await adminAgent.post(revealUrl('not-an-id')).set('X-CSRF-Token', adminCsrf);
      expect(bad.status).toBe(404);
    });
  });

  it('shows the register-type curl when a Project has no Notification Types', async () => {
    const { project } = await app
      .get(ProjectsService)
      .create({ name: 'Curl Example Service', slug: 'curl-example-svc' });
    try {
      const page = await adminAgent.get(`/projects/${project._id}?tab=notifications`);
      expect(page.text).toContain('id="curl-code-register"');
      expect(page.text).toContain('/api/v1/notification-types');
    } finally {
      await app.get(ProjectsService).delete(project._id.toString());
    }
  });

  it('splits the Project page: a health Overview, Notifications and Settings tabs, and a short header', async () => {
    const { project } = await app
      .get(ProjectsService)
      .create({ name: 'Tabbed Service', slug: 'tabbed-svc' });
    const id = project._id.toString();
    const types = app.get(NotificationTypesService);
    await types.create(id, { key: 'deploy.done', name: 'Deploy done' });
    try {
      const overview = (await adminAgent.get(`/projects/${id}`)).text;
      expect(overview).toContain('aria-label="Project sections"');
      expect(overview).toMatch(/href="\/projects\/[a-f0-9]{24}\?tab=overview" aria-current="page">Overview/);
      expect(overview).toContain('aria-label="Project health"');
      expect(overview).toContain('class="status is-warn"><span><span class="num">0 of 1</span> routed');
      expect(overview).toContain('<span class="tag mono">deploy.done</span>');
      expect(overview).toContain('Not set up');
      // The header keeps Edit; enable/disable and the key live in their tabs now
      expect(overview).not.toContain(`/projects/${id}/toggle`);
      expect(overview).not.toContain('id="api-key-value"');

      const settings = (await adminAgent.get(`/projects/${id}?tab=project`)).text;
      expect(settings).toContain(`action="/projects/${id}/toggle"`);
      expect(settings).toContain('id="deleteProjectModal"');
      expect(settings).toContain('Disable this Project');

      const notifications = (await adminAgent.get(`/projects/${id}?tab=notifications`)).text;
      expect(notifications).toContain('id="api-key"');
      expect(notifications).toContain('id="ip-allowlist"');
      expect(notifications).toContain('id="rotateKeyModal"');
      expect(notifications).not.toContain('id="deleteProjectModal"');

      // Key actions come back to the key
      const rotated = await adminAgent.post(`/projects/${id}/rotate-key`).type('form').send({ _csrf: adminCsrf });
      expect(rotated.headers.location).toBe(`/projects/${id}?tab=notifications#api-key`);
    } finally {
      await app.get(ProjectsService).delete(id);
    }
  });

  it('allows multiple projects to share revoked apiKeyId: null via partial unique index', async () => {
    const r1 = await adminAgent
      .post('/projects')
      .type('form')
      .send({ name: 'Revoked One', slug: 'revoked-one', _csrf: adminCsrf });
    const id1 = r1.headers.location.split('/').pop();

    const r2 = await adminAgent
      .post('/projects')
      .type('form')
      .send({ name: 'Revoked Two', slug: 'revoked-two', _csrf: adminCsrf });
    const id2 = r2.headers.location.split('/').pop();

    await adminAgent
      .post(`/projects/${id1}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    await adminAgent
      .post(`/projects/${id2}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });

    const p1 = await projectModel.findById(id1);
    const p2 = await projectModel.findById(id2);
    expect(p1?.apiKeyId).toBeNull();
    expect(p2?.apiKeyId).toBeNull();

    await adminAgent
      .post(`/projects/${id1}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
    await adminAgent
      .post(`/projects/${id2}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
  });

  it('performs full project lifecycle: create, search, bearer auth, cache hit, rotate, revoke, toggle, ip guard + TRUST_PROXY, partial-failure, and delete', async () => {
    // 1. Create project via Admin UI
    const createRes = await adminAgent
      .post('/projects')
      .type('form')
      .send({
        name: 'Billing Service',
        slug: 'billing-svc-test',
        description: 'Handles subscriptions and payments',
        allowedIps: '127.0.0.1\n::1',
        _csrf: adminCsrf,
      });

    expect(createRes.status).toBe(302);
    const redirectUrl = createRes.headers.location;
    expect(redirectUrl).toMatch(/\/projects\/[a-f0-9]{24}$/);
    const projectId = redirectUrl.split('/').pop();

    // Follow redirect to retrieve the new API key banner
    const showPage = await adminAgent.get(redirectUrl);
    expect(showPage.status).toBe(200);
    expect(showPage.text).toContain('Billing Service');
    expect(showPage.text).toContain('id="one-time-api-key"');
    expect(showPage.text).toContain('copy it again any time');

    const keyMatch = showPage.text.match(
      /dr_live_[a-f0-9]{16}\.[A-Za-z0-9_-]{32}/,
    );
    expect(keyMatch).not.toBeNull();
    const apiKey = keyMatch![0];
    const keyId = apiKey.slice('dr_live_'.length).split('.')[0];

    // Search in list view
    const searchRes = await adminAgent.get('/projects?q=billing-svc-test');
    expect(searchRes.status).toBe(200);
    expect(searchRes.text).toContain('Billing Service');

    // API key must never grant access to /*
    const adminApiAttempt = await request(app.getHttpServer())
      .get('/projects')
      .set('Authorization', `Bearer ${apiKey}`);
    expect(adminApiAttempt.status).toBe(302);
    expect(adminApiAttempt.headers.location).toBe('/login');

    // 2. Test Project API Key Guard (401 on missing / malformed)
    const noAuth = await request(app.getHttpServer()).get('/api/v1/projects/me');
    expect(noAuth.status).toBe(401);

    const malformedAuth = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', 'Bearer invalid-token');
    expect(malformedAuth.status).toBe(401);

    // 3. Test valid Bearer auth and verify Redis cache populated
    const validAuth = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${apiKey}`);
    expect(validAuth.status).toBe(200);
    expect(validAuth.body.success).toBe(true);
    expect(validAuth.body.project.slug).toBe('billing-svc-test');

    const cachedRaw = await redisService
      .getClient()
      .get(configCache.buildKey('project-by-key-id', keyId));
    expect(cachedRaw).not.toBeNull();

    // 4. Test Key Rotation (Immediate cutover)
    const rotateRes = await adminAgent
      .post(`/projects/${projectId}/rotate-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    expect(rotateRes.status).toBe(302);

    const postRotatePage = await adminAgent.get(redirectUrl);
    const newKeyMatch = postRotatePage.text.match(
      /dr_live_[a-f0-9]{16}\.[A-Za-z0-9_-]{32}/,
    );
    expect(newKeyMatch).not.toBeNull();
    const rotatedApiKey = newKeyMatch![0];
    expect(rotatedApiKey).not.toBe(apiKey);

    // Old key must immediately be rejected (401)
    const oldKeyCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${apiKey}`);
    expect(oldKeyCall.status).toBe(401);

    // New rotated key must succeed (200)
    const newKeyCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`);
    expect(newKeyCall.status).toBe(200);

    // 5. Test IP Allowlist & TRUST_PROXY behavior
    // Set allowedIps to 10.99.99.0/24; with TRUST_PROXY=false X-Forwarded-For must be ignored
    await adminAgent
      .post(`/projects/${projectId}`)
      .type('form')
      .send({
        name: 'Billing Service',
        allowedIps: '10.99.99.0/24',
        _csrf: adminCsrf,
      });

    const spoofedHeaderCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`)
      .set('X-Forwarded-For', '10.99.99.5');
    expect(spoofedHeaderCall.status).toBe(403);

    // Enable trust proxy on Express instance to verify TRUST_PROXY governs req.ip
    app.set('trust proxy', true);
    const trustedProxyCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`)
      .set('X-Forwarded-For', '10.99.99.5');
    expect(trustedProxyCall.status).toBe(200);
    app.set('trust proxy', false);

    // Restore unrestricted IP allowlist
    await adminAgent
      .post(`/projects/${projectId}`)
      .type('form')
      .send({
        name: 'Billing Service',
        allowedIps: '',
        _csrf: adminCsrf,
      });

    // 6. Test Partial-Failure banner when Redis DEL fails on mutation
    redisService.setFaultInjected(true);
    await adminAgent
      .post(`/projects/${projectId}/toggle`)
      .type('form')
      .send({ _csrf: adminCsrf });
    redisService.setFaultInjected(false);

    const partialFailPage = await adminAgent.get(redirectUrl);
    expect(partialFailPage.text).toContain('Redis cache invalidation failed');

    // Currently disabled by the toggle above -> 403 once cache cleared
    await configCache.flushConfigCache();
    const disabledCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`);
    expect(disabledCall.status).toBe(403);

    // Re-enable project
    await adminAgent
      .post(`/projects/${projectId}/toggle`)
      .type('form')
      .send({ _csrf: adminCsrf });

    // 7. Revoke & Regenerate Key
    await adminAgent
      .post(`/projects/${projectId}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    const revokedCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`);
    expect(revokedCall.status).toBe(401);

    await adminAgent
      .post(`/projects/${projectId}/regenerate-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    const postRegenPage = await adminAgent.get(redirectUrl);
    const regenApiKey = postRegenPage.text.match(
      /dr_live_[a-f0-9]{16}\.[A-Za-z0-9_-]{32}/,
    )![0];
    const afterRegenCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${regenApiKey}`);
    expect(afterRegenCall.status).toBe(200);

    // 8. Hard Delete Project
    const deleteRes = await adminAgent
      .post(`/projects/${projectId}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
    expect(deleteRes.status).toBe(302);
    expect(deleteRes.headers.location).toBe('/projects');

    const postDeleteCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${regenApiKey}`);
    expect(postDeleteCall.status).toBe(401);
  });
});
