import 'dotenv/config';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import type { Connection, Model } from 'mongoose';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import { RedisStore } from 'connect-redis';
import path from 'node:path';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/modules/app.module';
import { RedisService } from '../src/modules/redis/redis.service';
import { AppConfigService } from '../src/modules/config/app-config.service';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { AdminUser, AdminUserDocument } from '../src/modules/admin-auth/schemas/admin-user.schema';

describe('Admin Authentication & Session (e2e)', () => {
  let app: NestExpressApplication;
  let redisService: RedisService;
  let configService: AppConfigService;
  let adminUserModel: Model<AdminUserDocument>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configService = app.get(AppConfigService);
    redisService = app.get(RedisService);
    adminUserModel = app.get(getModelToken(AdminUser.name));

    app.set('trust proxy', configService.trustProxy);
    app.useStaticAssets(path.join(process.cwd(), 'src/public'));
    app.setBaseViewsDir(path.join(process.cwd(), 'src/views'));
    app.setViewEngine('ejs');

    app.use(cookieParser(configService.sessionSecret));
    app.use(
      session({
        store: new RedisStore({
          client: redisService.getClient(),
          prefix: configService.redisSessionPrefix,
        }),
        secret: configService.sessionSecret,
        resave: false,
        saveUninitialized: false,
        name: 'connect.sid',
        cookie: {
          httpOnly: true,
          secure: false,
          sameSite: 'lax',
          maxAge: configService.sessionMaxAgeMs,
        },
      }),
    );

    app.enableShutdownHooks();
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  beforeEach(async () => {
    const rateLimiter = app.get(AdminRateLimiterService);
    await rateLimiter.reset('127.0.0.1');
    await rateLimiter.reset('::ffff:127.0.0.1');
    await rateLimiter.reset('::1');
  });

  it('bootstraps the initial admin account in MongoDB admin_users', async () => {
    const admin = await adminUserModel.findOne({
      username: configService.adminBootstrapUsername,
    });
    expect(admin).not.toBeNull();
    expect(admin?.username).toBe(configService.adminBootstrapUsername);
    expect(admin?.passwordHash).toMatch(/^\$argon2/);
  });

  it('redirects unauthenticated requests to /admin/dashboard to /admin/login', async () => {
    const res = await request(app.getHttpServer()).get('/admin/dashboard');
    expect(res.status).toBe(302);
    expect(res.header.location).toBe('/admin/login');
  });

  it('GET /admin/login returns 200 with HTML, CSRF token and sets session cookie', async () => {
    const res = await request(app.getHttpServer()).get('/admin/login');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Admin Dashboard Sign In');
    expect(res.text).toContain('name="_csrf"');
    expect(res.headers['set-cookie']).toBeDefined();
  });

  it('rejects POST /admin/login without CSRF token with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .post('/admin/login')
      .send({
        username: configService.adminBootstrapUsername,
        password: configService.adminBootstrapPassword,
      });

    expect(res.status).toBe(403);
    expect(res.body.message).toContain('CSRF');
  });

  it('handles login failure and success with session cookie', async () => {
    const agent = request.agent(app.getHttpServer());

    // 1. Load login page to get CSRF token and session
    const loginPage = await agent.get('/admin/login');
    expect(loginPage.status).toBe(200);

    const csrfMatch = loginPage.text.match(/name="_csrf" value="([^"]+)"/);
    expect(csrfMatch).not.toBeNull();
    const csrfToken = csrfMatch![1];

    // 2. Submit wrong password -> redirects back to /admin/login
    const failedLogin = await agent
      .post('/admin/login')
      .send({
        _csrf: csrfToken,
        username: configService.adminBootstrapUsername,
        password: 'wrongPassword123!',
      });
    expect(failedLogin.status).toBe(302);
    expect(failedLogin.header.location).toBe('/admin/login');

    // Verify flash message
    const afterFailed = await agent.get('/admin/login');
    expect(afterFailed.text).toContain('Invalid username or password');

    // 3. Submit correct credentials -> redirects to /admin/dashboard
    const successfulLogin = await agent
      .post('/admin/login')
      .send({
        _csrf: csrfToken,
        username: configService.adminBootstrapUsername,
        password: configService.adminBootstrapPassword,
      });
    expect(successfulLogin.status).toBe(302);
    expect(successfulLogin.header.location).toBe('/admin/dashboard');

    // 4. Access /admin/dashboard while authenticated -> 200 OK
    const dashboardRes = await agent.get('/admin/dashboard');
    expect(dashboardRes.status).toBe(200);
    expect(dashboardRes.text).toContain('Overview');
    expect(dashboardRes.text).toContain(configService.adminBootstrapUsername);

    // 5. Logout -> redirects to /admin/login
    const logoutRes = await agent
      .post('/admin/logout')
      .send({ _csrf: csrfToken });
    expect(logoutRes.status).toBe(302);
    expect(logoutRes.header.location).toBe('/admin/login');

    // 6. Access /admin/dashboard again -> redirects to login
    const afterLogout = await agent.get('/admin/dashboard');
    expect(afterLogout.status).toBe(302);
    expect(afterLogout.header.location).toBe('/admin/login');
  });

  it('enforces rate limiting on repeated failed login attempts', async () => {
    const agent = request.agent(app.getHttpServer());
    const loginPage = await agent.get('/admin/login');
    const csrfMatch = loginPage.text.match(/name="_csrf" value="([^"]+)"/);
    const csrfToken = csrfMatch![1];

    let lastRes: any;
    for (let i = 0; i < 11; i++) {
      lastRes = await agent
        .post('/admin/login')
        .send({
          _csrf: csrfToken,
          username: 'wrongUser',
          password: 'wrongPassword',
        });
    }

    // 11th attempt should be rate limited (429)
    expect(lastRes.status).toBe(429);
    expect(lastRes.text).toContain('Too many login attempts');
  });
});
