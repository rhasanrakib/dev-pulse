import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/modules/app.module';
import { RedisService } from '../src/modules/redis/redis.service';
import { configureApp } from '../src/bootstrap-app';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { ApiRateLimiterService } from '../src/modules/shared/services/api-rate-limiter.service';

describe('Notification Types & Rate Limiting (E2E)', () => {
  let app: NestExpressApplication;
  let redisService: RedisService;
  let projectsService: ProjectsService;
  let notificationTypesService: NotificationTypesService;
  let apiRateLimiter: ApiRateLimiterService;

  let project1ApiKey: string;
  let project1Id: string;
  let project2ApiKey: string;
  let project2Id: string;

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
    projectsService = app.get(ProjectsService);
    notificationTypesService = app.get(NotificationTypesService);
    apiRateLimiter = app.get(ApiRateLimiterService);

    const adminRateLimiter = app.get(AdminRateLimiterService);
    await adminRateLimiter.reset('127.0.0.1');
    await adminRateLimiter.reset('::ffff:127.0.0.1');
    await adminRateLimiter.reset('::1');

    await app.init();

    // 1. Clean up potential leftover projects from prior runs
    for (const slug of ['nt-proj-1', 'nt-proj-2']) {
      const existing = await projectsService.findBySlug(slug);
      if (existing) {
        await projectsService.delete(existing._id.toString());
      }
    }

    // 2. Create two test projects
    const p1 = await projectsService.create({
      name: 'NT Project One',
      slug: 'nt-proj-1',
    });
    project1Id = p1.project._id.toString();
    project1ApiKey = p1.rawApiKey;

    const p2 = await projectsService.create({
      name: 'NT Project Two',
      slug: 'nt-proj-2',
    });
    project2Id = p2.project._id.toString();
    project2ApiKey = p2.rawApiKey;

    // 3. Log in admin session
    adminAgent = request.agent(app.getHttpServer());
    const loginPage = await adminAgent.get('/admin/login');
    const csrfMatch = loginPage.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    );
    adminCsrf = csrfMatch?.[1] || '';

    await adminAgent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password:
          process.env.ADMIN_BOOTSTRAP_PASSWORD || 'DevRelayAdminPassword2026!',
        _csrf: adminCsrf,
      });

    const dash = await adminAgent.get('/admin/dashboard');
    const dashCsrf = dash.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];
    if (dashCsrf) {
      adminCsrf = dashCsrf;
    }
  });

  afterAll(async () => {
    if (project1Id) await projectsService.delete(project1Id);
    if (project2Id) await projectsService.delete(project2Id);
    await app.close();
  });

  it('registers notification types via API with 201 Created and enforces 409 Conflict on duplicates', async () => {
    // 1. Register deploy.success for Project 1
    const res1 = await request(app.getHttpServer())
      .post('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project1ApiKey}`)
      .send({
        key: 'deploy.success',
        name: 'Deployment Succeeded',
        description: 'Fired when a production release lands',
      });

    expect(res1.status).toBe(201);
    expect(res1.body.key).toBe('deploy.success');
    expect(res1.body.projectId).toBe(project1Id);
    expect(res1.body.enabled).toBe(true);
    // Strict isolation: Never exposes routes or integrations
    expect(res1.body.routes).toBeUndefined();
    expect(res1.body.integrations).toBeUndefined();

    // 2. Duplicate key for the same project must return 409 Conflict
    const dupRes = await request(app.getHttpServer())
      .post('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project1ApiKey}`)
      .send({
        key: 'deploy.success',
        name: 'Duplicate Deployment Succeeded',
      });

    expect(dupRes.status).toBe(409);
    expect(dupRes.body.message).toContain('already exists for this project');

    // 3. Cross-project isolation: Project 2 CAN register the exact same key "deploy.success"
    const p2Res = await request(app.getHttpServer())
      .post('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project2ApiKey}`)
      .send({
        key: 'deploy.success',
        name: 'Project 2 Deployment',
      });

    expect(p2Res.status).toBe(201);
    expect(p2Res.body.projectId).toBe(project2Id);
  });

  it('lists only the authenticated project notification types via GET /api/v1/notification-types', async () => {
    // Register another type for Project 1
    await request(app.getHttpServer())
      .post('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project1ApiKey}`)
      .send({
        key: 'billing.invoice.generated',
        name: 'Invoice Generated',
      });

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project1ApiKey}`);

    expect(listRes.status).toBe(200);
    expect(Array.isArray(listRes.body)).toBe(true);
    expect(listRes.body.length).toBe(2);

    const keys = listRes.body.map((t: any) => t.key);
    expect(keys).toContain('deploy.success');
    expect(keys).toContain('billing.invoice.generated');

    // None of Project 2's data or routes are exposed
    for (const item of listRes.body) {
      expect(item.projectId).toBe(project1Id);
      expect(item.routes).toBeUndefined();
    }
  });

  it('supports full Notification Type management on Admin Project details page', async () => {
    // 1. View Project 1 details page
    const showPage = await adminAgent.get(`/admin/projects/${project1Id}`);
    expect(showPage.status).toBe(200);
    expect(showPage.text).toContain('Notification Types');
    expect(showPage.text).toContain('deploy.success');

    const pageCsrf = showPage.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];
    if (pageCsrf) adminCsrf = pageCsrf;

    // 2. Create a notification type via Admin UI
    const createRes = await adminAgent
      .post(`/admin/projects/${project1Id}/notification-types`)
      .type('form')
      .send({
        key: 'auth.lockout',
        name: 'User Account Locked',
        description: 'Excessive failed login attempts',
        _csrf: adminCsrf,
      });

    expect(createRes.status).toBe(302);
    expect(createRes.headers.location).toBe(`/admin/projects/${project1Id}`);

    const createdDoc = await notificationTypesService.findByKey(
      project1Id,
      'auth.lockout',
    );
    expect(createdDoc).not.toBeNull();
    expect(createdDoc!.enabled).toBe(true);

    // 2.5. Verify Redis cache hit + invalidation on edit
    const cachedBeforeEdit =
      await notificationTypesService.findCachedByProject(project1Id);
    expect(cachedBeforeEdit.some((t) => t.key === 'auth.lockout')).toBe(true);

    const editRes = await adminAgent
      .post(
        `/admin/projects/${project1Id}/notification-types/${createdDoc!._id}`,
      )
      .type('form')
      .send({
        name: 'Account Locked Alert',
        description: 'Updated description',
        _csrf: adminCsrf,
      });
    expect(editRes.status).toBe(302);

    const cachedAfterEdit =
      await notificationTypesService.findCachedByProject(project1Id);
    const updatedCached = cachedAfterEdit.find(
      (t) => t.key === 'auth.lockout',
    );
    expect(updatedCached?.name).toBe('Account Locked Alert');

    // 3. Toggle enabled
    const toggleRes = await adminAgent
      .post(
        `/admin/projects/${project1Id}/notification-types/${createdDoc!._id}/toggle`,
      )
      .type('form')
      .send({ _csrf: adminCsrf });

    expect(toggleRes.status).toBe(302);
    const toggledDoc = await notificationTypesService.findById(
      createdDoc!._id.toString(),
    );
    expect(toggledDoc!.enabled).toBe(false);

    // 4. Delete notification type
    const deleteRes = await adminAgent
      .post(
        `/admin/projects/${project1Id}/notification-types/${createdDoc!._id}/delete`,
      )
      .type('form')
      .send({ _csrf: adminCsrf });

    expect(deleteRes.status).toBe(302);
    const deletedDoc = await notificationTypesService.findById(
      createdDoc!._id.toString(),
    );
    expect(deletedDoc).toBeNull();
  });

  it('enforces Redis rate limits for authenticated projects (120 req / min) with 429 and Retry-After', async () => {
    // Reset rate limit key for Project 1
    await apiRateLimiter.reset(`project:${project1Id}`);

    // Fast-forward Redis counter to limit (120)
    const redisClient = redisService.getClient();
    const rateLimitPrefix =
      process.env.REDIS_RATELIMIT_PREFIX || 'devrelay:ratelimit:';
    const projectBucket = `${rateLimitPrefix}project:${project1Id}`;

    await redisClient.set(projectBucket, '120', 'EX', 60);

    // The 121st request should be rejected with 429
    const limitedRes = await request(app.getHttpServer())
      .get('/api/v1/notification-types')
      .set('Authorization', `Bearer ${project1ApiKey}`);

    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers['retry-after']).toBeDefined();
    expect(limitedRes.headers['x-ratelimit-limit']).toBe('120');
    expect(limitedRes.headers['x-ratelimit-remaining']).toBe('0');
    expect(limitedRes.body.error).toBe('Too Many Requests');

    // Clean up bucket
    await redisClient.del(projectBucket);
  });

  it('enforces Redis rate limits for unauthenticated/invalid-key IP callers (60 req / min) with 429', async () => {
    const redisClient = redisService.getClient();
    const rateLimitPrefix =
      process.env.REDIS_RATELIMIT_PREFIX || 'devrelay:ratelimit:';

    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
      await redisClient.set(`${rateLimitPrefix}unauth:${ip}`, '60', 'EX', 60);
    }

    const limitedRes = await request(app.getHttpServer())
      .get('/api/v1/notification-types')
      .set('Authorization', 'Bearer dr_live_invalid.secret');

    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers['retry-after']).toBeDefined();
    expect(limitedRes.headers['x-ratelimit-limit']).toBe('60');
    expect(limitedRes.headers['x-ratelimit-remaining']).toBe('0');

    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
      await redisClient.del(`${rateLimitPrefix}unauth:${ip}`);
    }
  });
});
