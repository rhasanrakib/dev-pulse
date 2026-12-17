import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { createTestApp, loginAdmin, waitFor, type Agent } from './support/test-app';
import { startFakeSshServer, type FakeSshServer } from './support/fake-ssh-server';
import { SshKeysService } from '../src/modules/ssh/ssh-keys.service';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';

const PREFIX = 'e2e-term-';
const LONG = 30000;

/** Everything a test socket received: control messages and terminal output. */
function collect(ws: WebSocket) {
  const got = { messages: [] as any[], output: '', closed: false };
  ws.on('message', (data, isBinary) => {
    if (isBinary) got.output += Buffer.from(data as Buffer).toString('utf8');
    else got.messages.push(JSON.parse(data.toString()));
  });
  ws.on('close', () => (got.closed = true));
  return got;
}

/** Resolves with the HTTP status the upgrade was refused with, or 101 when it opened. */
function upgradeStatus(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    ws.on('open', () => resolve(101));
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', () => resolve(0));
  });
}

describe('Browser terminal (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let servers: Model<ServerDocument>;
  let fake: FakeSshServer;
  let serverId: string;
  let base: string;
  let cookie: string;

  const ticket = async () => {
    const res = await agent.post(`/admin/terminal/${serverId}/ticket`).type('form').send({ _csrf: csrf });
    expect(res.status).toBe(200);
    return res.body.ticket as string;
  };
  const open = (t: string, { origin = base, withCookie = cookie, size = 'cols=100&rows=30' } = {}) =>
    new WebSocket(`${base.replace('http', 'ws')}/admin/terminal/ws?ticket=${encodeURIComponent(t)}&${size}`, {
      headers: { Origin: origin, ...(withCookie ? { Cookie: withCookie } : {}) },
    });

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    ({ agent, csrf } = await loginAdmin(app));
    const probe = await agent.get('/admin/terminal');
    cookie = String((probe as any).req.getHeader('cookie') ?? '');
    expect(cookie).toContain('connect.sid=');

    servers = app.get(getModelToken(Server.name));
    await servers.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await app.get(getModelToken('SshKey')).deleteMany({ name: { $regex: `^${PREFIX}` } });
    const keys = app.get(SshKeysService);
    const key = await keys.generate(`${PREFIX}key`);
    fake = await startFakeSshServer({ authorizedKeys: [await keys.privateKey(key._id.toString())] });
    serverId = (await servers.create({
      name: `${PREFIX}box`, host: fake.host, port: fake.port, username: 'deploy', sshKeyId: key._id, roles: ['run'],
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: fake.fingerprint },
    }))._id.toString();
  }, LONG);

  afterAll(async () => {
    await servers.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await app.get(getModelToken('SshKey')).deleteMany({ name: { $regex: `^${PREFIX}` } });
    await app.close();
    await fake?.close();
  }, LONG);

  it('links Terminal and SSH keys in the sidebar and lists servers to open', async () => {
    const page = await agent.get('/admin/terminal');
    expect(page.status).toBe(200);
    expect(page.text).toContain('href="/admin/ssh-keys"');
    expect(page.text).toMatch(/href="\/admin\/terminal" aria-current="page"/);
    expect(page.text).toContain(`href="/admin/terminal/${serverId}"`);
    expect((await agent.get('/admin/ssh-keys')).text).toMatch(/href="\/admin\/ssh-keys" aria-current="page"/);
  });

  it('serves the terminal page with xterm.js locally and inline styles allowed only there', async () => {
    const page = await agent.get(`/admin/terminal/${serverId}`);
    expect(page.status).toBe(200);
    const csp = page.headers['content-security-policy'];
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).toMatch(/connect-src 'self' ws:\/\/127\.0\.0\.1:\d+ wss:\/\/127\.0\.0\.1:\d+/);
    expect(page.text).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(page.text).not.toMatch(/\s(on[a-z]+|style)=/i);
    const strict = (await agent.get('/admin/terminal')).headers['content-security-policy'];
    expect(strict).toMatch(/style-src 'self'(;|$)/);
    expect(strict).not.toContain('unsafe-inline');

    for (const asset of ['/vendor/xterm/xterm.js', '/vendor/xterm/xterm.css', '/vendor/xterm-fit/addon-fit.js', '/js/terminal.js']) {
      expect((await agent.get(asset)).status).toBe(200);
    }
  });

  it('opens a shell: output streams back, keystrokes and resizes reach the server, exit closes it', async () => {
    const ws = open(await ticket());
    const got = collect(ws);
    expect(await upgradeStatus(ws)).toBe(101);
    await waitFor(() => got.messages.some((m) => m.type === 'ready'));
    expect(got.messages[0]).toEqual({ type: 'ready', server: `${PREFIX}box`, login: `deploy@${fake.host}` });
    await waitFor(() => got.output.includes('fake$ '));
    const shell = fake.shells[fake.shells.length - 1];
    expect(shell.size).toEqual({ cols: 100, rows: 30, term: 'xterm-256color' });

    ws.send(JSON.stringify({ type: 'input', data: 'whoami\r' }));
    await waitFor(() => got.output.includes('deploy'));
    ws.send(JSON.stringify({ type: 'resize', cols: 140, rows: 40 }));
    await waitFor(() => shell.resizes.length > 0);
    expect(shell.resizes[0]).toEqual({ cols: 140, rows: 40 });

    ws.send(JSON.stringify({ type: 'input', data: 'exit\r' }));
    await waitFor(() => got.closed);
    expect(got.messages).toContainEqual({ type: 'exit', reason: 'The shell ended' });
  }, LONG);

  it('closing the browser side ends the SSH shell', async () => {
    const ws = open(await ticket());
    const got = collect(ws);
    await waitFor(() => got.messages.some((m) => m.type === 'ready'));
    const shell = fake.shells[fake.shells.length - 1];
    ws.close();
    await waitFor(() => shell.closed);
  }, LONG);

  it('refuses other sites, missing or reused tickets, and other sessions', async () => {
    expect(await upgradeStatus(open(await ticket(), { origin: 'https://evil.example' }))).toBe(403);
    expect(await upgradeStatus(open('x'.repeat(32)))).toBe(401);

    const once = await ticket();
    const first = open(once);
    expect(await upgradeStatus(first)).toBe(101);
    first.close();
    expect(await upgradeStatus(open(once))).toBe(401);

    expect(await upgradeStatus(open(await ticket(), { withCookie: '' }))).toBe(401);
    const stranger = await request(app.getHttpServer()).get('/admin/login');
    const strangerCookie = String(stranger.headers['set-cookie']?.[0] ?? '').split(';')[0];
    expect(await upgradeStatus(open(await ticket(), { withCookie: strangerCookie }))).toBe(401);
  }, LONG);

  it('needs a CSRF token for a ticket and a login for the page', async () => {
    expect((await agent.post(`/admin/terminal/${serverId}/ticket`).type('form').send({})).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/admin/terminal/${serverId}`)).status).toBe(302);
  });
});
