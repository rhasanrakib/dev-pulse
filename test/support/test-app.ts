import 'dotenv/config';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConsoleLogger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../../src/modules/app.module';
import { configureApp } from '../../src/bootstrap-app';
import { AdminRateLimiterService } from '../../src/modules/admin-auth/services/admin-rate-limiter.service';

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
  return app;
}

/** Logs in as the bootstrap admin; returns the agent and its CSRF token. */
export async function loginAdmin(
  app: NestExpressApplication,
): Promise<{ agent: Agent; csrf: string }> {
  const agent = request.agent(app.getHttpServer());
  const loginPage = await agent.get('/admin/login');
  let csrf = extractCsrf(loginPage.text);

  const res = await agent
    .post('/admin/login')
    .type('form')
    .send({
      username: process.env.ADMIN_BOOTSTRAP_USERNAME || 'admin',
      password:
        process.env.ADMIN_BOOTSTRAP_PASSWORD || 'DevRelayAdminPassword2026!',
      _csrf: csrf,
    });
  if (res.status !== 302 || res.headers.location !== '/admin/dashboard') {
    throw new Error(`Admin login failed (${res.status})`);
  }

  const dash = await agent.get('/admin/dashboard');
  csrf = extractCsrf(dash.text) || csrf;
  return { agent, csrf };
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
