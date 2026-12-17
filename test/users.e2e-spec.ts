import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { SMTPServer } from 'smtp-server';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import * as argon2 from 'argon2';
import { createTestApp, E2E_OWNER, extractCsrf, loginAdmin, loginAs, type Agent } from './support/test-app';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { Integration, IntegrationDocument } from '../src/modules/integrations/schemas/integration.schema';
import { AdminUser, AdminUserDocument } from '../src/modules/admin-auth/schemas/admin-user.schema';
import { AppSetting, AppSettingDocument } from '../src/modules/users/schemas/app-setting.schema';
import { AccountMailService } from '../src/modules/users/services/account-mail.service';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { ROLE_PRESETS } from '../src/common/methods/access';
import { RedisService } from '../src/modules/redis/redis.service';
import { totp } from '../src/common/methods/totp';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';

const LONG = 30000;
const APP_URL = 'http://localhost:3999';
const PREFIX = 'e2e-users-';
const mail = (name: string) => `${PREFIX}${name}@example.test`;
const PASSWORD = 'e2e users strong password';
const IPS = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];
/** Text as EJS writes it into a page. */
const html = (t: string) => t.replace(/'/g, '&#39;');

interface Received {
  to: string[];
  raw: string;
}

/** A local SMTP server that records each message, decoded from quoted-printable. */
async function startSmtpServer() {
  const received: Received[] = [];
  const server = new SMTPServer({
    logger: false,
    secure: false,
    disabledCommands: ['STARTTLS', 'AUTH'],
    authOptional: true,
    onData(stream, session, cb) {
      let raw = '';
      stream.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      stream.on('end', () => {
        const decoded = raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
        received.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: decoded });
        cb();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.server.address() as AddressInfo;
  return { port, received, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const linkIn = (raw: string, kind: 'invite' | 'reset-password') =>
  raw.match(new RegExp(`(https?://[^\\s"<>]+)/admin/${kind}/([A-Za-z0-9_-]{43})`));

/** Scans the QR secret on the setup page and confirms a code; returns the recovery codes. */
async function completeSetup(agent: Agent): Promise<string[]> {
  const page = await agent.get('/admin/login/setup');
  const secret = page.text.match(/id="totp-secret">([A-Z2-7 ]+)</)![1].replace(/ /g, '');
  const done = await agent.post('/admin/login/setup').type('form').send({ _csrf: extractCsrf(page.text), code: totp(secret) });
  expect(done.status).toBe(200);
  expect(done.text).toContain('Save your recovery codes');
  return [...done.text.matchAll(/<li>([a-z2-9]{5}-[a-z2-9]{5})<\/li>/g)].map((m) => m[1]);
}

const waitFor = async <T>(fn: () => T | undefined, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('Users: invitations, access and password reset (e2e)', () => {
  let app: NestExpressApplication;
  let smtp: Awaited<ReturnType<typeof startSmtpServer>>;
  let users: Model<AdminUserDocument>;
  let integrationModel: Model<IntegrationDocument>;
  let settings: Model<AppSettingDocument>;
  let accountMail: AccountMailService;
  let previousSender: unknown;
  let integrationId: string;
  let owner: Agent;
  let ownerCsrf: string;

  const cleanup = async () => {
    await users.deleteMany({ $or: [{ email: { $regex: `^${PREFIX}` } }, { username: { $regex: `^${PREFIX}` } }] });
    await integrationModel.deleteMany({ name: { $regex: '^E2E Users ' } });
    await app.get<Model<ProjectDocument>>(getModelToken(Project.name)).deleteMany({ slug: 'e2e-users' });
  };

  const clearLimits = async () => {
    const limiter = app.get(AdminRateLimiterService);
    for (const ip of IPS) {
      await limiter.reset(ip);
      for (const b of ['forgot-ip', 'invite', 'reset']) await limiter.clear(b, ip);
    }
    for (const n of ['amy', 'reset', 'nobody', 'legacy']) await limiter.clear('forgot-email', mail(n));
  };

  beforeAll(async () => {
    smtp = await startSmtpServer();
    app = await createTestApp({ ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true', SMTP_TIMEOUT_MS: '5000', APP_URL });
    users = app.get(getModelToken(AdminUser.name));
    integrationModel = app.get(getModelToken(Integration.name));
    settings = app.get(getModelToken(AppSetting.name));
    accountMail = app.get(AccountMailService);
    await cleanup();
    await clearLimits();
    previousSender = (await settings.findOne({ key: 'account-email' }).lean())?.integrationId ?? null;

    const project = await app.get(ProjectsService).create({ name: 'E2E Users', slug: 'e2e-users' });
    const integration = await app.get(IntegrationsService).create({
      projectIds: [project.project._id.toString()],
      name: 'E2E Users Mail',
      provider: 'smtp',
      key: 'e2e-users-mail',
      smtpHost: '127.0.0.1',
      smtpPort: String(smtp.port),
      smtpSecurity: 'none',
      smtpFromEmail: 'pulse@school.test',
      smtpFromName: 'Dev Pulse',
    } as any);
    integrationId = integration._id.toString();
    ({ agent: owner, csrf: ownerCsrf } = await loginAdmin(app));
  }, LONG);

  afterAll(async () => {
    await settings.updateOne({ key: 'account-email' }, { $set: { integrationId: previousSender } }, { upsert: true });
    await cleanup();
    await app.close();
    await smtp.close();
  }, LONG);

  it('picks the Email Integration for account email in Settings and sends a test', async () => {
    const page = await owner.get('/admin/settings');
    expect(page.text).toContain('id="account-email"');
    expect(page.text).toContain('E2E Users Mail');
    await owner.post('/admin/settings/account-email').type('form').send({ _csrf: ownerCsrf, integrationId });
    expect((await accountMail.state()).ready).toBe(true);

    await owner.post('/admin/settings/account-email/test').type('form').send({ _csrf: ownerCsrf });
    const got = await waitFor(() => smtp.received.find((r) => r.to.includes(E2E_OWNER.email)));
    expect(got.raw).toContain('Dev Pulse account email test');
  }, LONG);

  it('invites by email with a link built from APP_URL, and the link works once', async () => {
    const form = await owner.get('/admin/users/new');
    expect(form.text).toContain('id="access-grid"');
    expect(form.text).toContain('Send invitation');

    const res = await owner
      .post('/admin/users')
      .set('Host', 'evil.example')
      .type('form')
      .send({ _csrf: ownerCsrf, email: mail('amy').toUpperCase(), name: 'Amy', role: 'deployer', 'access[notify]': 'view', 'access[deploy]': 'manage', 'access[servers]': 'view', 'access[network]': 'view', 'access[admin]': 'none' });
    expect(res.status).toBe(302);
    const list = await owner.get('/admin/users');
    expect(list.text).toContain(`Invited ${mail('amy')}. Sent to ${mail('amy')}.`);
    expect(list.text).toMatch(new RegExp(`data-user="${mail('amy')}"[\\s\\S]*?Deployer[\\s\\S]*?Invited`));

    const email = await waitFor(() => smtp.received.find((r) => r.to.includes(mail('amy'))));
    const link = linkIn(email.raw, 'invite')!;
    expect(link[1]).toBe(APP_URL);
    expect(email.raw).not.toContain('evil.example');
    const token = link[2];

    // The token is kept only as a hash
    const stored = await users.findOne({ email: mail('amy') }).lean();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored!.passwordHash).toBeNull();

    const visitor = request.agent(app.getHttpServer());
    const page = await visitor.get(`/admin/invite/${token}`);
    expect(page.status).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.text).toContain(mail('amy'));
    const csrf = extractCsrf(page.text);

    const weak = await visitor.post('/admin/invite').type('form').send({ _csrf: csrf, token, password: 'short', confirmPassword: 'short' });
    expect(weak.text).toContain('Use at least 12 characters');

    const ok = await visitor.post('/admin/invite').type('form').send({ _csrf: csrf, token, name: 'Amy P', password: PASSWORD, confirmPassword: PASSWORD });
    expect(ok.status).toBe(303);
    // Not signed in until the authenticator is set up
    expect(ok.headers.location).toBe('/admin/login/setup');
    expect((await visitor.get('/admin/dashboard')).headers.location).toBe('/admin/login');
    await completeSetup(visitor);
    const dash = await visitor.get('/admin/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.text).toContain('Amy P');

    const active = await users.findOne({ email: mail('amy') }).lean();
    expect(active!.status).toBe('active');
    expect(active!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(active!.role).toBe('deployer');

    const again = await request(app.getHttpServer()).get(`/admin/invite/${token}`);
    expect(again.status).toBe(410);
  }, LONG);

  it('shows a link to copy when no account email is set, and resending replaces it', async () => {
    await accountMail.setIntegration(null);
    try {
      await owner.post('/admin/users').type('form').send({ _csrf: ownerCsrf, email: mail('copy'), role: 'viewer', 'access[notify]': 'view', 'access[deploy]': 'view', 'access[servers]': 'view', 'access[network]': 'view', 'access[admin]': 'none' });
      const first = (await owner.get('/admin/users')).text;
      const oldToken = first.match(/\/admin\/invite\/([A-Za-z0-9_-]{43})/)![1];
      expect(first).toContain('Invitation link');
      // Shown once
      expect((await owner.get('/admin/users')).text).not.toContain(oldToken);

      const id = String((await users.findOne({ email: mail('copy') }).lean())!._id);
      await owner.post(`/admin/users/${id}/invite`).type('form').send({ _csrf: ownerCsrf });
      const second = (await owner.get('/admin/users')).text;
      const newToken = second.match(/\/admin\/invite\/([A-Za-z0-9_-]{43})/)![1];
      expect(newToken).not.toBe(oldToken);
      expect((await request(app.getHttpServer()).get(`/admin/invite/${oldToken}`)).status).toBe(410);
      expect((await request(app.getHttpServer()).get(`/admin/invite/${newToken}`)).status).toBe(200);
    } finally {
      await accountMail.setIntegration(integrationId);
    }
  }, LONG);

  it('lets a Viewer read but not change, and hides what they cannot use', async () => {
    const { agent, csrf } = await loginAs(app, mail('viewer'), 'viewer', ROLE_PRESETS.viewer);
    const services = await agent.get('/admin/services');
    expect(services.status).toBe(200);
    expect(services.text).toContain('id="readonly-note"');
    expect(services.text).toContain('class="main is-readonly"');

    const create = await agent.post('/admin/services').type('form').send({ _csrf: csrf, name: 'Nope' });
    expect(create.status).toBe(403);
    expect(create.text).toContain('You can view Deploy but not change it');

    const json = await agent.post('/admin/services').set('Accept', 'application/json').send({ _csrf: csrf });
    expect(json.status).toBe(403);
    expect(json.body.message).toContain('not change it');

    const dash = await agent.get('/admin/dashboard');
    expect(dash.text).not.toContain('href="/admin/users"');
    expect(dash.text).not.toContain('href="/admin/terminal"');
    expect(dash.text).toContain('href="/admin/services"');
    expect((await agent.get('/admin/users')).status).toBe(403);
    expect((await agent.get('/admin/settings')).status).toBe(403);
  }, LONG);

  it('lets a Deployer deploy but not change Servers or open the Terminal', async () => {
    const { agent, csrf } = await loginAs(app, mail('deployer'), 'deployer', ROLE_PRESETS.deployer);
    const services = await agent.get('/admin/services');
    expect(services.status).toBe(200);
    expect(services.text).not.toContain('id="readonly-note"');
    expect((await agent.get('/admin/servers')).status).toBe(200);
    expect((await agent.post('/admin/servers').type('form').send({ _csrf: csrf, name: 'x' })).status).toBe(403);
    expect((await agent.get('/admin/terminal')).status).toBe(403);
  }, LONG);

  it("never lets someone give more access than they have, or touch an Owner", async () => {
    const access = { ...ROLE_PRESETS.viewer, admin: 'manage' as const };
    const { agent, csrf } = await loginAs(app, mail('manager'), 'custom', access);

    await agent.post('/admin/users').type('form').send({ _csrf: csrf, email: mail('too-much'), role: 'custom', 'access[deploy]': 'manage' });
    expect((await agent.get('/admin/users/new')).text).toContain(html("You can't give more access than you have yourself (Deploy)"));

    await agent.post('/admin/users').type('form').send({ _csrf: csrf, email: mail('too-much'), role: 'owner' });
    expect((await agent.get('/admin/users/new')).text).toContain('Only an Owner can make someone an Owner');
    expect(await users.exists({ email: mail('too-much') })).toBeNull();

    const ownerId = String((await users.findOne({ email: E2E_OWNER.email }).lean())!._id);
    await agent.post(`/admin/users/${ownerId}/delete`).type('form').send({ _csrf: csrf });
    expect((await agent.get('/admin/users')).text).toContain('Only an Owner can remove an Owner');

    const me = String((await users.findOne({ email: mail('manager') }).lean())!._id);
    await agent.post(`/admin/users/${me}`).type('form').send({ _csrf: csrf, role: 'custom', 'access[admin]': 'manage', 'access[deploy]': 'view' });
    expect((await agent.get(`/admin/users/${me}`)).text).toContain(html("You can't change your own access"));
  }, LONG);

  it('applies access changes and removal on the next request', async () => {
    const { agent } = await loginAs(app, mail('changing'), 'viewer', ROLE_PRESETS.viewer);
    expect((await agent.get('/admin/services')).status).toBe(200);
    const id = String((await users.findOne({ email: mail('changing') }).lean())!._id);

    await owner.post(`/admin/users/${id}`).type('form').send({ _csrf: ownerCsrf, email: mail('changing'), role: 'custom', 'access[notify]': 'view', 'access[deploy]': 'none', 'access[servers]': 'view', 'access[network]': 'view', 'access[admin]': 'none' });
    expect((await users.findById(id).lean())!.role).toBe('custom');
    expect((await agent.get('/admin/services')).status).toBe(403);
    expect((await agent.get('/admin/projects')).status).toBe(200);

    await owner.post(`/admin/users/${id}/delete`).type('form').send({ _csrf: ownerCsrf });
    const gone = await agent.get('/admin/projects');
    expect(gone.status).toBe(302);
    expect(gone.headers.location).toBe('/admin/login');
  }, LONG);

  it("won't let an Owner remove themselves", async () => {
    const me = String((await users.findOne({ email: E2E_OWNER.email }).lean())!._id);
    await owner.post(`/admin/users/${me}/delete`).type('form').send({ _csrf: ownerCsrf });
    expect((await owner.get('/admin/users')).text).toContain(html("You can't remove yourself"));
    expect(await users.exists({ email: E2E_OWNER.email })).not.toBeNull();
  }, LONG);

  it('resets a forgotten password by email: same answer for any email, one use, every session signed out', async () => {
    const { agent: oldSession } = await loginAs(app, mail('reset'), 'viewer', ROLE_PRESETS.viewer, PASSWORD);
    const before = smtp.received.length;

    const visitor = request.agent(app.getHttpServer());
    const forgot = await visitor.get('/admin/forgot-password');
    expect(forgot.text).toContain('id="forgot-password"');
    const csrf = extractCsrf(forgot.text);

    const unknown = await visitor.post('/admin/forgot-password').set('Host', 'evil.example').type('form').send({ _csrf: csrf, email: mail('nobody') });
    const known = await visitor.post('/admin/forgot-password').set('Host', 'evil.example').type('form').send({ _csrf: csrf, email: mail('reset') });
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(unknown.text).toContain('If that email has an account, a reset link is on its way');
    expect(known.text).toContain('If that email has an account, a reset link is on its way');

    const email = await waitFor(() => smtp.received.slice(before).find((r) => r.to.includes(mail('reset'))));
    expect(smtp.received.slice(before).some((r) => r.to.includes(mail('nobody')))).toBe(false);
    const link = linkIn(email.raw, 'reset-password')!;
    expect(link[1]).toBe(APP_URL);
    const token = link[2];

    const page = await visitor.get(`/admin/reset-password/${token}`);
    expect(page.status).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    const newPassword = 'a brand new e2e password';
    const done = await visitor.post('/admin/reset-password').type('form').send({ _csrf: extractCsrf(page.text), token, password: newPassword, confirmPassword: newPassword });
    expect(done.status).toBe(303);
    expect(done.headers.location).toBe('/admin/login');
    expect((await visitor.get('/admin/login')).text).toContain('Password changed');

    // Signed out everywhere, the link is used up, and a notice went out
    expect((await oldSession.get('/admin/dashboard')).headers.location).toBe('/admin/login');
    expect((await request(app.getHttpServer()).get(`/admin/reset-password/${token}`)).status).toBe(410);
    await waitFor(() => smtp.received.slice(before).find((r) => r.raw.includes('Your Dev Pulse password was changed')));

    const signIn = request.agent(app.getHttpServer());
    const c = extractCsrf((await signIn.get('/admin/login')).text);
    expect((await signIn.post('/admin/login').type('form').send({ _csrf: c, email: mail('reset'), password: PASSWORD })).status).toBe(200);
    expect((await signIn.post('/admin/login').type('form').send({ _csrf: c, email: mail('reset'), password: newPassword })).headers.location).toBe('/admin/login/verify');

    // Redis holds no reset token in plain text, and nothing for this User once used
    const redis = app.get(RedisService).getClient();
    const keys = await redis.keys('devrelay:auth:reset*');
    for (const k of keys) {
      expect(k).not.toContain(token);
      expect(await redis.get(k)).not.toContain(token);
    }
    const id = String((await users.findOne({ email: mail('reset') }).lean())!._id);
    expect(await redis.get(`devrelay:auth:reset-user:${id}`)).toBeNull();
  }, LONG);

  it('sends at most 3 reset emails an hour for one address', async () => {
    const visitor = request.agent(app.getHttpServer());
    const csrf = extractCsrf((await visitor.get('/admin/forgot-password')).text);
    const before = smtp.received.length;
    for (let i = 0; i < 4; i++) {
      const res = await visitor.post('/admin/forgot-password').type('form').send({ _csrf: csrf, email: mail('reset') });
      expect(res.text).toContain('If that email has an account');
    }
    await new Promise((r) => setTimeout(r, 500));
    const sent = smtp.received.slice(before).filter((r) => r.to.includes(mail('reset')));
    // The previous test used one of the 3
    expect(sent).toHaveLength(2);
  }, LONG);

  it('lets an Owner reset a lost authenticator, which signs the User out until they set up a new one', async () => {
    const { agent } = await loginAs(app, mail('lost-phone'), 'viewer', ROLE_PRESETS.viewer, PASSWORD);
    const id = String((await users.findOne({ email: mail('lost-phone') }).lean())!._id);
    expect((await owner.get('/admin/users')).text).toContain(`data-dialog-open="#reset-2fa-${id}"`);

    await owner.post(`/admin/users/${id}/authenticator/reset`).type('form').send({ _csrf: ownerCsrf });
    expect((await owner.get('/admin/users')).text).toContain('Reset the authenticator of');
    expect((await agent.get('/admin/dashboard')).headers.location).toBe('/admin/login');

    const again = request.agent(app.getHttpServer());
    const csrf = extractCsrf((await again.get('/admin/login')).text);
    const res = await again.post('/admin/login').type('form').send({ _csrf: csrf, email: mail('lost-phone'), password: PASSWORD });
    expect(res.headers.location).toBe('/admin/login/setup');
    await completeSetup(again);
    expect((await again.get('/admin/dashboard')).status).toBe(200);

    // Nobody resets their own from Users
    const me = String((await users.findOne({ email: E2E_OWNER.email }).lean())!._id);
    await owner.post(`/admin/users/${me}/authenticator/reset`).type('form').send({ _csrf: ownerCsrf });
    expect((await owner.get('/admin/users')).text).toContain('Change your own authenticator under Account');
  }, LONG);

  it('asks accounts from before emails to add one before anything else', async () => {
    const passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    await users.collection.insertOne({ username: `${PREFIX}legacy`, passwordHash, role: 'owner', access: { ...ROLE_PRESETS.owner }, status: 'active', sessionVersion: 0 } as any);

    const agent = request.agent(app.getHttpServer());
    const csrf = extractCsrf((await agent.get('/admin/login')).text);
    const res = await agent.post('/admin/login').type('form').send({ _csrf: csrf, email: `${PREFIX}legacy`, password: PASSWORD });
    expect(res.headers.location).toBe('/admin/login/setup');
    await completeSetup(agent);
    expect((await agent.get('/admin/dashboard')).headers.location).toBe('/admin/account');
    expect((await agent.get('/admin/services')).headers.location).toBe('/admin/account');

    const account = await agent.get('/admin/account');
    expect(account.text).toContain('Add your email');
    await agent.post('/admin/account/email').type('form').send({ _csrf: extractCsrf(account.text), email: mail('legacy'), currentPassword: PASSWORD });
    expect((await agent.get('/admin/services')).status).toBe(200);
    const saved = await users.findOne({ email: mail('legacy') }).lean();
    expect(saved!.username).toBeUndefined();
  }, LONG);
});
