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
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { AdminUser, type AdminUserDocument } from '../src/modules/admin-auth/schemas/admin-user.schema';
import { ROLE_PRESETS } from '../src/common/constants/access.constants';
import { ensureE2eOwner, extractCsrf, loginAdmin, loginAs } from './support/test-app';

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
    await ensureE2eOwner(app);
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

  it('redirects unauthenticated requests from GET /settings to /login', async () => {
    const res = await request(app.getHttpServer()).get('/settings');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  it('renders GET /settings for authenticated admin with runtime config and no MongoDB settings collection', async () => {
    const { agent } = await loginAdmin(app);

    // 3. Access settings page
    const settingsRes = await agent.get('/settings');
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.text).toContain('Runtime Configuration');
    expect(settingsRes.text).toContain('Flush Config Cache');
    expect(settingsRes.text).toContain('Account email');
    expect(settingsRes.text).not.toContain('/settings/password');
    expect(settingsRes.text).toContain('devrelay:config:v1:*');
  });

  it('flushes only devrelay:config:v1:* keys, preserving sessions, rate limits, and bull keys', async () => {
    const { agent } = await loginAdmin(app);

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
    const settingsPage = await agent.get('/settings');
    const settingsCsrf = settingsPage.text.match(
      /name="_csrf" value="([a-f0-9]+)"/,
    )?.[1];

    // 4. Trigger flush cache
    const flushRes = await agent
      .post('/settings/flush-cache')
      .type('form')
      .send({ _csrf: settingsCsrf });

    expect(flushRes.status).toBe(302);
    expect(flushRes.headers.location).toBe('/settings');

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
    const postFlushSettings = await agent.get('/settings');
    expect(postFlushSettings.status).toBe(200);

    // Clean up sample keys
    await client.del(rateLimitKey, bullKey);
  });

  it('changes a password on the Account page, signs out other sessions, and enforces it on next login', async () => {
    const email = 'e2e-settings-password@example.test';
    const initialPassword = 'e2e initial password words';
    const { agent, csrf } = await loginAs(app, email, 'viewer', ROLE_PRESETS.viewer, initialPassword);
    const other = await loginAs(app, email, 'viewer', ROLE_PRESETS.viewer, initialPassword);

    const tooShort = await agent.post('/account/password').type('form')
      .send({ currentPassword: initialPassword, newPassword: 'short', confirmPassword: 'short', _csrf: csrf });
    expect(tooShort.status).toBe(302);
    // The message sits under the field it is about, which is marked invalid and focused
    let page = (await agent.get('/account')).text;
    expect(page).toMatch(/<p class="field-error" id="newPassword-error">[\s\S]*?Use at least 12 characters/);
    expect(page).toMatch(/id="newPassword"[^>]*aria-describedby="newPassword-help newPassword-error"[^>]*aria-invalid="true"[^>]*autofocus/);
    expect(page).not.toContain('class="callout is-error"');

    const mismatch = await agent.post('/account/password').type('form')
      .send({ currentPassword: initialPassword, newPassword: 'brand new password for e2e', confirmPassword: 'something else entirely', _csrf: csrf });
    expect(mismatch.status).toBe(302);
    page = (await agent.get('/account')).text;
    expect(page).toMatch(/<p class="field-error" id="confirmPassword-error">[\s\S]*?The passwords don&#39;t match/);

    const wrongCurrent = await agent.post('/account/password').type('form')
      .send({ currentPassword: 'not my password at all', newPassword: 'brand new password for e2e', confirmPassword: 'brand new password for e2e', _csrf: csrf });
    expect(wrongCurrent.status).toBe(302);
    expect((await agent.get('/account')).text).toMatch(/<p class="field-error" id="currentPassword-error">[\s\S]*?Your current password is wrong/);

    const newPassword = 'brand new password for e2e';
    const changeRes = await agent.post('/account/password').type('form')
      .send({ currentPassword: initialPassword, newPassword, confirmPassword: newPassword, _csrf: csrf });
    expect(changeRes.status).toBe(302);
    // This session stays; the other one is signed out
    expect((await agent.get('/account')).status).toBe(200);
    expect((await other.agent.get('/dashboard')).headers.location).toBe('/login');

    const fresh = request.agent(app.getHttpServer());
    const csrf2 = extractCsrf((await fresh.get('/login')).text);
    const oldLoginRes = await fresh.post('/login').type('form').send({ email, password: initialPassword, _csrf: csrf2 });
    expect(oldLoginRes.status).toBe(200);
    expect(oldLoginRes.text).toContain('Wrong email or password');
    const newLoginRes = await fresh.post('/login').type('form').send({ email, password: newPassword, _csrf: csrf2 });
    expect(newLoginRes.status).toBe(302);
    expect(newLoginRes.headers.location).toBe('/login/verify');

    await app.get<Model<AdminUserDocument>>(getModelToken(AdminUser.name)).deleteOne({ email });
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
