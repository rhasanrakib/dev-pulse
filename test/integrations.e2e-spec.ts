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
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { ConfigCacheService } from '../src/modules/cache/config-cache.service';
import { ProjectsService } from '../src/modules/projects/projects.service';

const PROJECT_SLUG = 'e2e-integrations-owner';

describe('Global Integrations, AES-256-GCM Credentials & SSRF Guard (E2E)', () => {
  let app: NestExpressApplication;
  let redisService: RedisService;
  let integrationModel: Model<IntegrationDocument>;
  let integrationsService: IntegrationsService;
  let configCache: ConfigCacheService;
  let adminAgent: any;
  let adminCsrf: string;
  let projectId: string;
  let projectsService: ProjectsService;

  async function deleteTestProject() {
    const existing = await projectsService.findBySlug(PROJECT_SLUG);
    if (existing) await projectsService.delete(existing._id.toString());
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    configureApp(app);

    redisService = app.get(RedisService);
    integrationModel = app.get<Model<IntegrationDocument>>(
      getModelToken(Integration.name),
    );
    integrationsService = app.get(IntegrationsService);
    configCache = app.get(ConfigCacheService);
    projectsService = app.get(ProjectsService);

    const rateLimiter = app.get(AdminRateLimiterService);
    await rateLimiter.reset('127.0.0.1');
    await rateLimiter.reset('::ffff:127.0.0.1');
    await rateLimiter.reset('::1');

    await integrationModel.deleteMany({
      name: {
        $in: [
          'Test Discord Primary',
          'Test Discord Secondary',
          'Test Discord Updated',
          'Test Slack Ops',
        ],
      },
    });

    await app.init();

    await deleteTestProject();
    const { project } = await projectsService.create({
      name: 'E2E Integrations Owner',
      slug: PROJECT_SLUG,
    });
    projectId = project._id.toString();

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
    redisService.setFaultInjected(false);
    await integrationModel.deleteMany({
      name: {
        $in: [
          'Test Discord Primary',
          'Test Discord Secondary',
          'Test Discord Updated',
          'Test Slack Ops',
        ],
      },
    });
    await deleteTestProject();
    await app.close();
  });

  it('redirects unauthenticated requests from /admin/integrations to /admin/login', async () => {
    const res = await request(app.getHttpServer()).get('/admin/integrations');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
  });

  it('requires at least one existing Project on create', async () => {
    const noProject = await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: 'Test Discord Primary',
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/1/no-project',
        _csrf: adminCsrf,
      });
    expect(noProject.headers.location).toBe('/admin/integrations/new');
    const form = await adminAgent.get('/admin/integrations/new');
    expect(form.text).toContain('Select at least one Project');
    expect(form.text).toContain('E2E Integrations Owner');

    await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: 'Test Discord Primary',
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/1/no-project',
        projectIds: ['000000000000000000000000'],
        _csrf: adminCsrf,
      });
    const form2 = await adminAgent.get('/admin/integrations/new');
    expect(form2.text).toContain('One or more selected Projects do not exist');
    expect(
      await integrationModel.countDocuments({ name: 'Test Discord Primary' }),
    ).toBe(0);
  });

  it('creates multiple integrations per provider with AES-256-GCM encryption, non-exposure in HTML, blank retention, encrypted cache, partial-failure handling, and deletion', async () => {
    const secretDiscordUrl =
      'https://discord.com/api/webhooks/111222333444/super-secret-webhook-token-xyz';
    const secretDiscordUrl2 =
      'https://discordapp.com/api/webhooks/555666777888/another-secret-token-abc';
    const secretSlackUrl =
      'https://hooks.slack.com/services/T0001/B0002/SECRETTOKEN999';

    // 1. Create two Discord integrations and one Slack integration
    const res1 = await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: 'Test Discord Primary',
        provider: 'discord',
        webhookUrl: secretDiscordUrl,
        username: 'AlertBot',
        projectIds: [projectId],
        _csrf: adminCsrf,
      });
    expect(res1.status).toBe(302);

    await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: 'Test Discord Secondary',
        provider: 'discord',
        webhookUrl: secretDiscordUrl2,
        projectIds: [projectId],
        _csrf: adminCsrf,
      });

    await adminAgent
      .post('/admin/integrations')
      .type('form')
      .send({
        name: 'Test Slack Ops',
        provider: 'slack',
        webhookUrl: secretSlackUrl,
        projectIds: [projectId],
        _csrf: adminCsrf,
      });

    // 2. Verify non-exposure in list view and verify MongoDB stores AES-256-GCM envelope
    const listRes = await adminAgent.get('/admin/integrations');
    expect(listRes.status).toBe(200);
    expect(listRes.text).toContain('Test Discord Primary');
    expect(listRes.text).toContain('Test Discord Secondary');
    expect(listRes.text).toContain('Test Slack Ops');
    expect(listRes.text).toContain('E2E Integrations Owner');
    expect(listRes.text).not.toContain('super-secret-webhook-token-xyz');
    expect(listRes.text).not.toContain('SECRETTOKEN999');

    const primaryDoc = await integrationModel
      .findOne({ name: 'Test Discord Primary' })
      .exec();
    expect(primaryDoc).not.toBeNull();
    expect(primaryDoc!.credentialsEncrypted.startsWith('v1:')).toBe(true);
    expect(primaryDoc!.credentialsEncrypted).not.toContain('discord.com');
    const originalEncrypted = primaryDoc!.credentialsEncrypted;
    expect(primaryDoc!.projectIds.map(String)).toEqual([projectId]);
    expect(primaryDoc!.config).toEqual({ username: 'AlertBot' });

    // 3. Edit form displays masked status and omits decrypted secret
    const editForm = await adminAgent.get(
      `/admin/integrations/${primaryDoc!._id}/edit`,
    );
    expect(editForm.status).toBe(200);
    expect(editForm.text).toContain('Configured — leave blank to keep');
    expect(editForm.text).not.toContain('super-secret-webhook-token-xyz');

    // 4. Editing with blank webhookUrl preserves existing encrypted credential
    await adminAgent
      .post(`/admin/integrations/${primaryDoc!._id}`)
      .type('form')
      .send({
        name: 'Test Discord Updated',
        webhookUrl: '',
        username: 'AlertBotV2',
        projectIds: [projectId],
        _csrf: adminCsrf,
      });

    const afterBlankEdit = await integrationModel
      .findById(primaryDoc!._id)
      .exec();
    expect(afterBlankEdit!.name).toBe('Test Discord Updated');
    expect(afterBlankEdit!.credentialsEncrypted).toBe(originalEncrypted);
    expect(integrationsService.decryptWebhookUrl(afterBlankEdit!)).toBe(
      secretDiscordUrl,
    );

    // 5. Redis cached integration keeps credentialsEncrypted encrypted (no plaintext)
    const cachedIntegration = await integrationsService.findByIdCached(
      primaryDoc!._id.toString(),
    );
    expect(cachedIntegration).not.toBeNull();
    expect(cachedIntegration!.credentialsEncrypted).toBe(originalEncrypted);

    const rawRedisCached = await redisService
      .getClient()
      .get(configCache.buildKey('integration', primaryDoc!._id.toString()));
    expect(rawRedisCached).not.toBeNull();
    expect(rawRedisCached).not.toContain('super-secret-webhook-token-xyz');

    // 6. Toggle integration & verify partial failure surfacing when Redis DEL fails
    redisService.setFaultInjected(true);
    await adminAgent
      .post(`/admin/integrations/${primaryDoc!._id}/toggle`)
      .type('form')
      .send({ _csrf: adminCsrf });
    redisService.setFaultInjected(false);

    const postPartialToggle = await adminAgent.get('/admin/integrations');
    expect(postPartialToggle.text).toContain('Redis cache invalidation failed');

    // 7. Delete all created test integrations
    const allTestDocs = await integrationModel
      .find({
        name: {
          $in: [
            'Test Discord Updated',
            'Test Discord Secondary',
            'Test Slack Ops',
          ],
        },
      })
      .exec();

    for (const doc of allTestDocs) {
      await adminAgent
        .post(`/admin/integrations/${doc._id}/delete`)
        .type('form')
        .send({ _csrf: adminCsrf });
    }

    const remaining = await integrationModel.countDocuments({
      name: {
        $in: [
          'Test Discord Updated',
          'Test Discord Secondary',
          'Test Slack Ops',
        ],
      },
    });
    expect(remaining).toBe(0);
  });
});
