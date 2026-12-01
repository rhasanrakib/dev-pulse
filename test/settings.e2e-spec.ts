import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import { RedisStore } from 'connect-redis';
import { join } from 'node:path';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/modules/app.module';
import { RedisService } from '../src/modules/redis/redis.service';
import { AppConfigService } from '../src/modules/config/app-config.service';
import {
  ConfigCacheInvalidationError,
  ConfigCacheService,
} from '../src/modules/cache/config-cache.service';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';

describe('Settings & Config Cache (E2E)', () => {
  let app: NestExpressApplication;
  let redisService: RedisService;
  let configCacheService: ConfigCacheService;
  let rateLimiter: AdminRateLimiterService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.enableShutdownHooks();

    const config = app.get(AppConfigService);
    redisService = app.get(RedisService);
    configCacheService = app.get(ConfigCacheService);
    rateLimiter = app.get(AdminRateLimiterService);

    app.useStaticAssets(join(process.cwd(), 'src/public'), {
      prefix: '/static/',
    });
    app.setBaseViewsDir(join(process.cwd(), 'src/views'));
    app.setViewEngine('ejs');

    const redisStore = new RedisStore({
      client: redisService.getClient() as any,
      prefix: config.redisSessionPrefix,
    });

    app.use(cookieParser());
    app.use(
      session({
        store: redisStore,
        secret: config.sessionSecret,
        resave: false,
        saveUninitialized: false,
        name: 'devrelay_session',
        cookie: {
          httpOnly: true,
          secure: config.isProduction,
          sameSite: 'lax',
          maxAge: config.sessionMaxAgeMs,
        },
      }),
    );

    await app.init();
  });

  beforeEach(async () => {
    await rateLimiter.reset('127.0.0.1');
    await rateLimiter.reset('::ffff:127.0.0.1');
    await rateLimiter.reset('::1');
  });

  afterAll(async () => {
    redisService.setFaultInjected(false);
    await app.close();
  });

  it('redirects unauthenticated requests from GET /admin/settings to /admin/login', async () => {
    const res = await request(app.getHttpServer()).get('/admin/settings');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
  });

  it('renders GET /admin/settings for authenticated admin with runtime config and no MongoDB settings collection', async () => {
    const agent = request.agent(app.getHttpServer());

    // 1. Get login page for CSRF
    const loginPageRes = await agent.get('/admin/login');
    const csrfMatch = loginPageRes.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    );
    const csrfToken = csrfMatch?.[1];

    // 2. Log in
    await agent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password: process.env.ADMIN_BOOTSTRAP_PASSWORD || 'ChangeMeSuperSecret123!',
        _csrf: csrfToken,
      });

    // 3. Access settings page
    const settingsRes = await agent.get('/admin/settings');
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.text).toContain('Runtime Configuration');
    expect(settingsRes.text).toContain('Flush Config Cache');
    expect(settingsRes.text).toContain('Change Admin Password');
    expect(settingsRes.text).toContain('devrelay:config:v1:*');
  });

  it('flushes only devrelay:config:v1:* keys, preserving sessions, rate limits, and bull keys', async () => {
    const agent = request.agent(app.getHttpServer());

    // 1. Login to establish session
    const loginPage = await agent.get('/admin/login');
    const csrf = loginPage.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];

    await agent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password: process.env.ADMIN_BOOTSTRAP_PASSWORD || 'ChangeMeSuperSecret123!',
        _csrf: csrf,
      });

    // 2. Seed various keys in Redis
    const client = redisService.getClient();
    const configKey1Name = configCacheService.buildKey('sample_project');
    const configKey2Name = configCacheService.buildKey('sample_integration');
    const rateLimitKey = `${process.env.REDIS_RATELIMIT_PREFIX || 'devrelay:ratelimit:'}sample_ip`;
    const bullKey = `${process.env.REDIS_BULL_PREFIX || 'devrelay:bull:'}sample_queue`;

    await client.set(configKey1Name, 'project_data');
    await client.set(configKey2Name, 'integration_data');
    await client.set(rateLimitKey, '10');
    await client.set(bullKey, 'job_data');

    // 3. Extract CSRF token from settings page
    const settingsPage = await agent.get('/admin/settings');
    const settingsCsrf = settingsPage.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    )?.[1];

    // 4. Trigger flush cache
    const flushRes = await agent
      .post('/admin/settings/flush-cache')
      .type('form')
      .send({ _csrf: settingsCsrf });

    expect(flushRes.status).toBe(302);
    expect(flushRes.headers.location).toBe('/admin/settings');

    // 5. Verify config keys are purged
    const configKey1 = await client.get(configKey1Name);
    const configKey2 = await client.get(configKey2Name);
    expect(configKey1).toBeNull();
    expect(configKey2).toBeNull();

    // 6. Verify non-config keys remain intact
    const rateLimitVal = await client.get(rateLimitKey);
    const bullVal = await client.get(bullKey);
    expect(rateLimitVal).toBe('10');
    expect(bullVal).toBe('job_data');

    // 7. Verify session is still valid
    const postFlushSettings = await agent.get('/admin/settings');
    expect(postFlushSettings.status).toBe(200);

    // Clean up sample keys
    await client.del(rateLimitKey, bullKey);
  });

  it('allows admin to change password and enforces new password on next login', async () => {
    const agent = request.agent(app.getHttpServer());

    // 1. Log in with initial password
    const loginPage = await agent.get('/admin/login');
    const csrf = loginPage.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];
    const initialPassword =
      process.env.ADMIN_BOOTSTRAP_PASSWORD || 'ChangeMeSuperSecret123!';

    await agent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password: initialPassword,
        _csrf: csrf,
      });

    // 2. Change password
    const settingsPage = await agent.get('/admin/settings');
    const settingsCsrf = settingsPage.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    )?.[1];

    const newPassword = 'BrandNewPassword2026!Secure';
    const changeRes = await agent
      .post('/admin/settings/password')
      .type('form')
      .send({
        currentPassword: initialPassword,
        newPassword,
        confirmPassword: newPassword,
        _csrf: settingsCsrf,
      });

    expect(changeRes.status).toBe(302);

    // 3. Logout
    await agent
      .post('/admin/logout')
      .type('form')
      .send({ _csrf: settingsCsrf });

    // 4. Try login with old password - should fail
    const loginPage2 = await agent.get('/admin/login');
    const csrf2 = loginPage2.text.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];

    const oldLoginRes = await agent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password: initialPassword,
        _csrf: csrf2,
      });
    expect(oldLoginRes.status).toBe(302);
    expect(oldLoginRes.headers.location).toBe('/admin/login');

    // 5. Login with new password - should succeed
    const newLoginRes = await agent
      .post('/admin/login')
      .type('form')
      .send({
        username: 'admin',
        password: newPassword,
        _csrf: csrf2,
      });
    expect(newLoginRes.status).toBe(302);
    expect(newLoginRes.headers.location).toBe('/admin/dashboard');

    // 6. Restore original password for idempotency
    const settingsPage3 = await agent.get('/admin/settings');
    const csrf3 = settingsPage3.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    )?.[1];
    await agent
      .post('/admin/settings/password')
      .type('form')
      .send({
        currentPassword: newPassword,
        newPassword: initialPassword,
        confirmPassword: initialPassword,
        _csrf: csrf3,
      });
  });

  it('surfaces ConfigCacheInvalidationError when Redis invalidation fails under fault injection', async () => {
    redisService.setFaultInjected(true);

    await expect(
      configCacheService.invalidate('sample_key'),
    ).rejects.toThrow(ConfigCacheInvalidationError);

    redisService.setFaultInjected(false);
  });

  it('performs real Redis cache-aside reads, singleflight deduplication, and TTL expiration', async () => {
    const key = 'e2e_ttl_test_key';
    await configCacheService.invalidate(key);

    let fetchCount = 0;
    const fetcher = async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 30));
      return { value: 'hello-world', count: fetchCount };
    };

    // Concurrent miss -> singleflight runs fetcher once
    const [r1, r2] = await Promise.all([
      configCacheService.getOrSet(key, fetcher, { ttlSeconds: 1 }),
      configCacheService.getOrSet(key, fetcher, { ttlSeconds: 1 }),
    ]);

    expect(fetchCount).toBe(1);
    expect(r1).toEqual({ value: 'hello-world', count: 1 });
    expect(r2).toEqual({ value: 'hello-world', count: 1 });

    // Immediate hit -> fetcher not called again
    const r3 = await configCacheService.getOrSet(key, fetcher, { ttlSeconds: 1 });
    expect(fetchCount).toBe(1);
    expect(r3).toEqual({ value: 'hello-world', count: 1 });

    // Wait for 1s TTL expiration -> fetcher runs again
    await new Promise((r) => setTimeout(r, 1150));
    const r4 = await configCacheService.getOrSet(key, fetcher, { ttlSeconds: 1 });
    expect(fetchCount).toBe(2);
    expect(r4).toEqual({ value: 'hello-world', count: 2 });

    await configCacheService.invalidate(key);
  });
});
