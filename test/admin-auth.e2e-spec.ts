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
import { E2E_OWNER, ensureE2eOwner, ensureUser, extractCsrf, loginAs, signIn, totpSecretFor } from './support/test-app';
import { base32Decode, hotp, totp } from '../src/common/methods/totp';
import { TwoFactorService } from '../src/modules/admin-auth/services/two-factor.service';
import { ROLE_PRESETS } from '../src/common/constants/access.constants';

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
    await ensureE2eOwner(app);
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

  it('has an Owner whose password is an argon2id hash', async () => {
    const owner = await adminUserModel.findOne({ role: 'owner', status: 'active' });
    expect(owner).not.toBeNull();
    expect(owner?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await adminUserModel.countDocuments({ email: { $exists: false }, username: { $exists: false } })).toBe(0);
  });

  it('redirects unauthenticated requests to /dashboard to /login', async () => {
    const res = await request(app.getHttpServer()).get('/dashboard');
    expect(res.status).toBe(302);
    expect(res.header.location).toBe('/login');
  });

  it('GET /login asks for an email, links to password reset, and sets a session cookie', async () => {
    const res = await request(app.getHttpServer()).get('/login');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Sign in to Dev Pulse');
    expect(res.text).toContain('name="email"');
    expect(res.text).not.toContain('name="username"');
    expect(res.text).toContain('href="/forgot-password"');
    expect(res.text).toContain('name="_csrf"');
    expect(res.headers['set-cookie']).toBeDefined();
  });

  it('rejects POST /login without CSRF token with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .post('/login')
      .send({ email: E2E_OWNER.email, password: E2E_OWNER.password });

    expect(res.status).toBe(403);
    expect(res.body.message).toContain('CSRF');
  });

  it('signs in with email, gives the same answer for a wrong email and a wrong password, and signs out', async () => {
    const agent = request.agent(app.getHttpServer());
    const loginPage = await agent.get('/login');
    const csrfToken = extractCsrf(loginPage.text);
    const before = loginPage.headers['set-cookie']?.[0]?.split(';')[0];

    const wrongPassword = await agent.post('/login').send({ _csrf: csrfToken, email: E2E_OWNER.email, password: 'wrong password 123' });
    const wrongEmail = await agent.post('/login').send({ _csrf: csrfToken, email: 'nobody-here@example.test', password: 'wrong password 123' });
    expect(wrongPassword.status).toBe(200);
    expect(wrongEmail.status).toBe(200);
    expect(wrongPassword.text).toContain('Wrong email or password');
    expect(wrongEmail.text).toContain('Wrong email or password');
    // The email stays filled in; the password never comes back
    expect(wrongPassword.text).toContain(`value="${E2E_OWNER.email}"`);
    expect(wrongPassword.text).not.toContain('wrong password 123');

    // Emails are not case sensitive; the password alone doesn't sign in
    const ok = await agent.post('/login').send({ _csrf: csrfToken, email: E2E_OWNER.email.toUpperCase(), password: E2E_OWNER.password });
    expect(ok.status).toBe(302);
    expect(ok.header.location).toBe('/login/verify');
    expect((await agent.get('/dashboard')).header.location).toBe('/login');

    const verifyPage = await agent.get('/login/verify');
    expect(verifyPage.text).toContain('Enter your authenticator code');
    expect(verifyPage.headers['cache-control']).toBe('no-store');
    const wrong = await agent.post('/login/verify').send({ _csrf: csrfToken, code: '000000' === totp(totpSecretFor(E2E_OWNER.email)) ? '111111' : '000000' });
    expect(wrong.status).toBe(200);
    expect(wrong.text).toContain('That code didn');

    const code = totp(totpSecretFor(E2E_OWNER.email));
    const verified = await agent.post('/login/verify').send({ _csrf: csrfToken, code });
    expect(verified.status).toBe(302);
    expect(verified.header.location).toBe('/dashboard');
    // A new session id once signed in
    const after = verified.headers['set-cookie']?.[0]?.split(';')[0];
    expect(after).toBeDefined();
    expect(after).not.toBe(before);

    const dashboardRes = await agent.get('/dashboard');
    expect(dashboardRes.status).toBe(200);
    expect(dashboardRes.text).toContain('Overview');
    expect(dashboardRes.text).toContain(E2E_OWNER.email);
    expect(dashboardRes.text).toContain('href="/users"');

    const logoutRes = await agent.post('/logout').send({ _csrf: extractCsrf(dashboardRes.text) });
    expect(logoutRes.status).toBe(302);
    expect(logoutRes.header.location).toBe('/login');

    const afterLogout = await agent.get('/dashboard');
    expect(afterLogout.status).toBe(302);
    expect(afterLogout.header.location).toBe('/login');
  });

  it('never accepts the same authenticator code twice, and takes a recovery code once', async () => {
    const users = adminUserModel;
    await ensureE2eOwner(app);
    const first = await signIn(app, E2E_OWNER.email, E2E_OWNER.password);
    expect((await first.agent.get('/dashboard')).status).toBe(200);

    // The same code again, in a new sign-in: refused
    const agent = request.agent(app.getHttpServer());
    const csrf = extractCsrf((await agent.get('/login')).text);
    await agent.post('/login').send({ _csrf: csrf, email: E2E_OWNER.email, password: E2E_OWNER.password });
    const usedStep = (await users.findOne({ email: E2E_OWNER.email }).lean())!.totp!.lastStep;
    const usedCode = hotp(base32Decode(totpSecretFor(E2E_OWNER.email)), usedStep);
    const replay = await agent.post('/login/verify').send({ _csrf: csrf, code: usedCode });
    expect(replay.status).toBe(200);

    // A recovery code works once
    const codes = await app.get(TwoFactorService).renewRecoveryCodes(String((await users.findOne({ email: E2E_OWNER.email }))!._id));
    const rec = await agent.post('/login/verify').send({ _csrf: csrf, code: codes[0].toUpperCase() });
    expect(rec.status).toBe(302);
    expect(rec.header.location).toBe('/dashboard');
    expect((await agent.get('/dashboard')).text).toContain('You used a recovery code; 9 left');

    const again = request.agent(app.getHttpServer());
    const c2 = extractCsrf((await again.get('/login')).text);
    await again.post('/login').send({ _csrf: c2, email: E2E_OWNER.email, password: E2E_OWNER.password });
    expect((await again.post('/login/verify').send({ _csrf: c2, code: codes[0] })).status).toBe(200);
  });

  it('makes a User without an authenticator set one up before signing in', async () => {
    const email = 'e2e-auth-setup@example.test';
    const password = 'e2e setup correct horse';
    await ensureUser(app, email, password, 'viewer', ROLE_PRESETS.viewer);
    await adminUserModel.updateOne({ email }, { $set: { totp: null, recoveryCodes: [] } });

    const agent = request.agent(app.getHttpServer());
    const csrf = extractCsrf((await agent.get('/login')).text);
    const res = await agent.post('/login').send({ _csrf: csrf, email, password });
    expect(res.header.location).toBe('/login/setup');
    expect((await agent.get('/login/verify')).header.location).toBe('/login');

    const page = await agent.get('/login/setup');
    expect(page.text).toContain('<svg');
    const secret = page.text.match(/id="totp-secret">([A-Z2-7 ]+)</)![1].replace(/ /g, '');
    // Not stored until confirmed
    expect((await adminUserModel.findOne({ email }).lean())!.totp).toBeNull();

    const bad = await agent.post('/login/setup').send({ _csrf: csrf, code: '12345' });
    expect(bad.text).toContain('That code doesn');
    const done = await agent.post('/login/setup').send({ _csrf: csrf, code: totp(secret) });
    expect(done.status).toBe(200);
    const codes = [...done.text.matchAll(/<li>([a-z2-9]{5}-[a-z2-9]{5})<\/li>/g)].map((m) => m[1]);
    expect(codes).toHaveLength(10);
    expect((await agent.get('/dashboard')).status).toBe(200);

    const saved = await adminUserModel.findOne({ email }).lean();
    expect(saved!.totp!.secretEncrypted).not.toContain(secret);
    expect(JSON.stringify(saved!.recoveryCodes)).not.toContain(codes[0]);
    await adminUserModel.deleteOne({ email });
  });

  it('signs out sessions from before authenticators were required', async () => {
    const email = 'e2e-auth-old-session@example.test';
    const { agent } = await loginAs(app, email, 'viewer', ROLE_PRESETS.viewer);
    await adminUserModel.updateOne({ email }, { $set: { totp: null } });
    const res = await agent.get('/dashboard');
    expect(res.header.location).toBe('/login');
    await adminUserModel.deleteOne({ email });
  });

  it('enforces rate limiting on repeated failed login attempts', async () => {
    const agent = request.agent(app.getHttpServer());
    const loginPage = await agent.get('/login');
    const csrfToken = extractCsrf(loginPage.text);

    let lastRes: any;
    for (let i = 0; i < 11; i++) {
      lastRes = await agent.post('/login').send({ _csrf: csrfToken, email: `wrong-${i}@example.test`, password: 'wrongPassword' });
    }

    expect(lastRes.status).toBe(429);
    expect(lastRes.text).toContain('Too many sign-in attempts');
  });

  it('serves the favicon and links it from every page head', async () => {
    const login = await request(app.getHttpServer()).get('/login');
    expect(login.text).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    expect(login.text).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    for (const [file, type] of [['/favicon.ico', 'image/'], ['/favicon.svg', 'image/svg+xml'], ['/apple-touch-icon.png', 'image/png']]) {
      const res = await request(app.getHttpServer()).get(file);
      expect([file, res.status]).toEqual([file, 200]);
      expect(res.headers['content-type']).toContain(type);
    }
  });

  describe('with TWO_FACTOR_ENABLED=false', () => {
    // An own property shadows the class getter; deleting it turns 2FA back on
    const turnOn = () => delete (configService as any).twoFactorEnabled;
    beforeEach(() => {
      Object.defineProperty(configService, 'twoFactorEnabled', { get: () => false, configurable: true });
    });
    afterEach(turnOn);

    it('signs in with the password alone, even a User without an authenticator', async () => {
      const email = 'e2e-auth-no-2fa@example.test';
      const password = 'e2e user correct horse battery';
      await ensureUser(app, email, password, 'viewer', ROLE_PRESETS.viewer);
      await adminUserModel.updateOne({ email }, { $set: { totp: null } });

      const agent = request.agent(app.getHttpServer());
      const csrf = extractCsrf((await agent.get('/login')).text);
      const res = await agent.post('/login').type('form').send({ email, password, _csrf: csrf });
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/dashboard');
      expect((await agent.get('/dashboard')).status).toBe(200);

      // No code steps, and no authenticator on the Account page
      expect((await agent.get('/login/verify')).headers.location).toBe('/login');
      expect((await agent.get('/login/setup')).headers.location).toBe('/login');
      const account = await agent.get('/account');
      expect(account.status).toBe(200);
      expect(account.text).not.toContain('id="account-authenticator"');
      await adminUserModel.deleteOne({ email });
    });

    it('still refuses a wrong password', async () => {
      const agent = request.agent(app.getHttpServer());
      const csrf = extractCsrf((await agent.get('/login')).text);
      const res = await agent.post('/login').type('form').send({ email: E2E_OWNER.email, password: 'not the password', _csrf: csrf });
      expect(res.status).toBe(200);
      expect(res.text).toContain('Wrong email or password');
    });

    it('asks for the authenticator again once turned back on', async () => {
      turnOn();
      const email = 'e2e-auth-2fa-back-on@example.test';
      const password = 'e2e user correct horse battery';
      await ensureUser(app, email, password, 'viewer', ROLE_PRESETS.viewer);
      const agent = request.agent(app.getHttpServer());
      const csrf = extractCsrf((await agent.get('/login')).text);
      const res = await agent.post('/login').type('form').send({ email, password, _csrf: csrf });
      expect(res.headers.location).toBe('/login/verify');
      await adminUserModel.deleteOne({ email });
    });
  });
});
