import 'dotenv/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../src/app.module';
import { RedisService } from '../src/redis/redis.service';
import { configureApp } from '../src/bootstrap-app';
import { AdminRateLimiterService } from '../src/admin-auth/admin-rate-limiter.service';
import { Project, ProjectDocument } from '../src/projects/schemas/project.schema';
import { ConfigCacheService } from '../src/cache/config-cache.service';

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
      slug: { $in: ['billing-svc-test', 'revoked-one', 'revoked-two'] },
    });

    await app.init();

    // Authenticate admin session
    adminAgent = request.agent(app.getHttpServer());
    const loginPage = await adminAgent.get('/admin/login');
    const csrfMatch = loginPage.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    );
    adminCsrf = csrfMatch?.[1] || '';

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
    const dashCsrf = dash.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];
    if (dashCsrf) {
      adminCsrf = dashCsrf;
    }
  });

  afterAll(async () => {
    redisService.setFaultInjected(false);
    await projectModel.deleteMany({
      slug: { $in: ['billing-svc-test', 'revoked-one', 'revoked-two'] },
    });
    await app.close();
  });

  it('redirects unauthenticated users trying to access /admin/projects', async () => {
    const res = await request(app.getHttpServer()).get('/admin/projects');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
  });

  it('rejects malformed IP/CIDR entries on project creation', async () => {
    const res = await adminAgent
      .post('/admin/projects')
      .type('form')
      .send({
        name: 'Bad IP Service',
        slug: 'bad-ip-svc',
        allowedIps: '999.999.999.999/24',
        _csrf: adminCsrf,
      });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/projects/new');

    const newPage = await adminAgent.get('/admin/projects/new');
    expect(newPage.text).toContain('Invalid IP address or CIDR range');
  });

  it('allows multiple projects to share revoked apiKeyId: null via partial unique index', async () => {
    const r1 = await adminAgent
      .post('/admin/projects')
      .type('form')
      .send({ name: 'Revoked One', slug: 'revoked-one', _csrf: adminCsrf });
    const id1 = r1.headers.location.split('/').pop();

    const r2 = await adminAgent
      .post('/admin/projects')
      .type('form')
      .send({ name: 'Revoked Two', slug: 'revoked-two', _csrf: adminCsrf });
    const id2 = r2.headers.location.split('/').pop();

    await adminAgent
      .post(`/admin/projects/${id1}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    await adminAgent
      .post(`/admin/projects/${id2}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });

    const p1 = await projectModel.findById(id1);
    const p2 = await projectModel.findById(id2);
    expect(p1?.apiKeyId).toBeNull();
    expect(p2?.apiKeyId).toBeNull();

    await adminAgent
      .post(`/admin/projects/${id1}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
    await adminAgent
      .post(`/admin/projects/${id2}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
  });

  it('performs full project lifecycle: create, search, bearer auth, cache hit, rotate, revoke, toggle, ip guard + TRUST_PROXY, partial-failure, and delete', async () => {
    // 1. Create project via Admin UI
    const createRes = await adminAgent
      .post('/admin/projects')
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
    expect(redirectUrl).toMatch(/\/admin\/projects\/[a-f0-9]{24}$/);
    const projectId = redirectUrl.split('/').pop();

    // Follow redirect to retrieve the one-time API key banner
    const showPage = await adminAgent.get(redirectUrl);
    expect(showPage.status).toBe(200);
    expect(showPage.text).toContain('Billing Service');
    expect(showPage.text).toContain('One-Time API Key');

    const keyMatch = showPage.text.match(
      /dr_live_[a-f0-9]{16}\.[A-Za-z0-9_-]{32}/,
    );
    expect(keyMatch).not.toBeNull();
    const apiKey = keyMatch![0];
    const keyId = apiKey.slice('dr_live_'.length).split('.')[0];

    // Search in list view
    const searchRes = await adminAgent.get('/admin/projects?q=billing-svc-test');
    expect(searchRes.status).toBe(200);
    expect(searchRes.text).toContain('Billing Service');

    // API key must never grant access to /admin/*
    const adminApiAttempt = await request(app.getHttpServer())
      .get('/admin/projects')
      .set('Authorization', `Bearer ${apiKey}`);
    expect(adminApiAttempt.status).toBe(302);
    expect(adminApiAttempt.headers.location).toBe('/admin/login');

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
      .post(`/admin/projects/${projectId}/rotate-key`)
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
      .post(`/admin/projects/${projectId}`)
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
      .post(`/admin/projects/${projectId}`)
      .type('form')
      .send({
        name: 'Billing Service',
        allowedIps: '',
        _csrf: adminCsrf,
      });

    // 6. Test Partial-Failure banner when Redis DEL fails on mutation
    redisService.setFaultInjected(true);
    await adminAgent
      .post(`/admin/projects/${projectId}/toggle`)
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
      .post(`/admin/projects/${projectId}/toggle`)
      .type('form')
      .send({ _csrf: adminCsrf });

    // 7. Revoke & Regenerate Key
    await adminAgent
      .post(`/admin/projects/${projectId}/revoke-key`)
      .type('form')
      .send({ _csrf: adminCsrf });
    const revokedCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${rotatedApiKey}`);
    expect(revokedCall.status).toBe(401);

    await adminAgent
      .post(`/admin/projects/${projectId}/regenerate-key`)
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
      .post(`/admin/projects/${projectId}/delete`)
      .type('form')
      .send({ _csrf: adminCsrf });
    expect(deleteRes.status).toBe(302);
    expect(deleteRes.headers.location).toBe('/admin/projects');

    const postDeleteCall = await request(app.getHttpServer())
      .get('/api/v1/projects/me')
      .set('Authorization', `Bearer ${regenApiKey}`);
    expect(postDeleteCall.status).toBe(401);
  });
});
