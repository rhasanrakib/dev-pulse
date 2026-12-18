import 'dotenv/config';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConsoleLogger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../../src/modules/app.module';
import { configureApp } from '../../src/bootstrap-app';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { AdminRateLimiterService } from '../../src/modules/admin-auth/services/admin-rate-limiter.service';
import { AdminAuthService } from '../../src/modules/admin-auth/services/admin-auth.service';
import { AdminUser, type AdminUserDocument } from '../../src/modules/admin-auth/schemas/admin-user.schema';
import { ROLE_PRESETS } from '../../src/common/constants/access.constants';
import type { Access, Role } from '../../src/common/interfaces/access.interface';
import { createHash } from 'node:crypto';
import { AppConfigService } from '../../src/modules/config/app-config.service';
import { encryptSecret } from '../../src/common/methods/crypto.util';
import { base32Encode, totp } from '../../src/common/methods/totp';

export type Agent = ReturnType<typeof request.agent>;

/**
 * Boots the full AppModule against the real MongoDB/Redis from `.env`.
 * `env` overrides are applied before AppConfigService reads process.env.
 */
export async function createTestApp(
  env: Record<string, string> = {},
  { realLogger = false } = {},
): Promise<NestExpressApplication> {
  Object.assign(process.env, env);
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<NestExpressApplication>({
    bodyParser: false,
  });
  // The default TestingLogger drops log/warn; use the production logger
  // when a test needs to inspect what DevRelay actually writes.
  if (realLogger) app.useLogger(new ConsoleLogger());
  configureApp(app);

  const rateLimiter = app.get(AdminRateLimiterService);
  for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
    await rateLimiter.reset(ip);
  }

  await app.init();
  await ensureE2eOwner(app);
  return app;
}

/** For specs that build their own app: makes sure the e2e Owner can sign in. */
export function ensureE2eOwner(app: NestExpressApplication) {
  return ensureUser(app, E2E_OWNER.email, E2E_OWNER.password, 'owner', ROLE_PRESETS.owner);
}

/**
 * The Owner e2e tests sign in as. Tests share the dev database, so they use
 * their own account instead of the one people sign in with; one per Jest
 * worker, because an authenticator code works only once and parallel suites
 * would otherwise race for it.
 */
export const E2E_OWNER = {
  email: `e2e-owner${process.env.JEST_WORKER_ID && process.env.JEST_WORKER_ID !== '1' ? `-${process.env.JEST_WORKER_ID}` : ''}@example.test`,
  password: 'e2e owner correct horse battery',
};

/** The authenticator secret of a test User (fixed, so tests can make codes). */
export const totpSecretFor = (email: string) => base32Encode(createHash('sha1').update(`e2e-totp:${email}`).digest());

/** Creates or resets an active User with this password, access and authenticator. */
export async function ensureUser(
  app: NestExpressApplication,
  email: string,
  password: string,
  role: Role,
  access: Access,
): Promise<AdminUserDocument> {
  const users = app.get<Model<AdminUserDocument>>(getModelToken(AdminUser.name));
  const passwordHash = await app.get(AdminAuthService).hashPassword(password);
  const limiter = app.get(AdminRateLimiterService);
  await limiter.clear('login-account', email);
  const config = app.get(AppConfigService);
  const totp = { secretEncrypted: encryptSecret(totpSecretFor(email), config.encryptionKey), enabledAt: new Date(), lastStep: -1 };
  return (await users.findOneAndUpdate(
    { email },
    { $set: { email, passwordHash, role, access, status: 'active', invite: null, totp } },
    { upsert: true, returnDocument: 'after' },
  ))!;
}

/** Signs in as a new User with the given access; returns the agent, CSRF token and User. */
export async function loginAs(
  app: NestExpressApplication,
  email: string,
  role: Role,
  access: Access,
  password = 'e2e user correct horse battery',
): Promise<{ agent: Agent; csrf: string; user: AdminUserDocument }> {
  const user = await ensureUser(app, email, password, role, access);
  const { agent, csrf } = await signIn(app, email, password);
  return { agent, csrf, user };
}

/** Email, password, then the authenticator code; returns the signed-in agent. */
export async function signIn(app: NestExpressApplication, email: string, password: string) {
  const agent = request.agent(app.getHttpServer());
  const loginPage = await agent.get('/login');
  let csrf = extractCsrf(loginPage.text);
  const res = await agent.post('/login').type('form').send({ email, password, _csrf: csrf });
  if (res.status !== 302 || res.headers.location !== '/login/verify') {
    throw new Error(`Login as ${email} failed (${res.status} ${res.headers.location ?? ''})`);
  }
  const verify = await agent.post('/login/verify').type('form').send({ code: totp(totpSecretFor(email)), _csrf: csrf });
  if (verify.status !== 302 || verify.headers.location !== '/dashboard') {
    throw new Error(`Authenticator step for ${email} failed (${verify.status})`);
  }
  const dash = await agent.get('/dashboard');
  csrf = extractCsrf(dash.text) || csrf;
  return { agent, csrf };
}

/** Signs in as the e2e Owner; returns the agent and its CSRF token. */
export async function loginAdmin(
  app: NestExpressApplication,
): Promise<{ agent: Agent; csrf: string }> {
  await ensureE2eOwner(app);
  return signIn(app, E2E_OWNER.email, E2E_OWNER.password);
}

export function extractCsrf(html: string): string {
  return html.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1] || '';
}

export interface ReceivedWebhook {
  path: string;
  body: any;
  at: number;
}

export type WebhookHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  attempt: number,
) => void;

/**
 * Local stand-in for Discord/Slack. Routes by the first path segment to a
 * handler; the default handler answers 204. `attempt` counts prior requests
 * to the same path, so handlers can fail N times then succeed.
 */
export async function startWebhookServer(
  handlers: Record<string, WebhookHandler> = {},
) {
  const received: ReceivedWebhook[] = [];
  const attempts = new Map<string, number>();

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = req.url || '/';
      const attempt = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, attempt);
      received.push({
        path,
        body: raw ? JSON.parse(raw) : undefined,
        at: Date.now(),
      });
      const handler = handlers[path.split('/')[1]];
      if (handler) handler(req, res, attempt);
      else res.writeHead(204).end();
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    received,
    receivedAt: (prefix: string) =>
      received.filter((r) => r.path.startsWith(prefix)),
    reset() {
      received.length = 0;
      attempts.clear();
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** Polls `check` until it returns truthy or the timeout elapses. */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  { timeoutMs = 10000, intervalMs = 50 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
