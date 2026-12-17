import { NestExpressApplication } from '@nestjs/platform-express';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import request from 'supertest';
import { createTestApp, loginAdmin, waitFor, type Agent } from './support/test-app';
import { startFakeSshServer, type FakeReply, type FakeSshServer, type RecordedExec } from './support/fake-ssh-server';
import { SshKeysService } from '../src/modules/ssh/ssh-keys.service';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';
import { NginxSite, NginxSiteDocument } from '../src/modules/nginx/schemas/nginx-site.schema';
import { Certificate, CertificateDocument } from '../src/modules/nginx/schemas/certificate.schema';
import { sha256 } from '../src/common/methods/nginx-conf';

const PREFIX = 'e2e-nginx-';
const LONG = 60000;
const AVAIL = '/etc/nginx/sites-available';
const ENABLED = '/etc/nginx/sites-enabled';
const CONFD = '/etc/nginx/conf.d';

/** An nginx host in memory: the fake SSH server answers the scan, apply and certbot commands from it. */
function nginxHost() {
  const state = {
    files: new Map<string, string>(),
    links: new Map<string, string>(),
    certs: [] as { name: string; domains: string[]; expires: string }[],
    testFails: false,
    certbotDelayMs: 0,
    handler: (e: RecordedExec): FakeReply | undefined => {
      const c = e.command;
      if (c.includes('certbot certificates')) {
        if (state.certs.length === 0) return { stdout: 'No certificates found.\n' };
        return {
          stdout: 'Found the following certs:\n' + state.certs.map((x) =>
            `  Certificate Name: ${x.name}\n    Domains: ${x.domains.join(' ')}\n    Expiry Date: ${x.expires} (VALID: 89 days)\n    Certificate Path: /etc/letsencrypt/live/${x.name}/fullchain.pem\n`).join(''),
        };
      }
      if (c.includes('certbot --nginx')) {
        const domains = [...c.matchAll(/ -d (\S+)/g)].map((m) => m[1]);
        state.certs.push({ name: domains[0], domains, expires: '2027-03-01 00:00:00+00:00' });
        return { stdout: `Requesting a certificate for ${domains.join(' and ')}\nSuccessfully deployed certificate\n`, delayMs: state.certbotDelayMs };
      }
      if (c.includes('certbot renew')) return { stdout: c.includes('--dry-run') ? 'Congratulations, all simulated renewals succeeded\n' : 'Certificate not yet due for renewal\n' };
      if (c.includes('for d in /etc/nginx')) {
        const lines: string[] = [];
        for (const d of [AVAIL, ENABLED, CONFD]) {
          lines.push(`D\t${d}`);
          for (const [p, content] of state.files) if (p.startsWith(`${d}/`)) lines.push(`F\t${p}`, Buffer.from(content).toString('base64'));
          for (const [p, target] of state.links) if (p.startsWith(`${d}/`)) lines.push(`L\t${p}\t${target}`);
        }
        return { stdout: lines.join('\n') + '\n' };
      }
      const m = / sh (write|delete|link|unlink|rename) (\S+) (\S+) (\S+)$/.exec(c);
      if (m) {
        const [, change, path, want] = m;
        const extra = m[4] === "''" ? '' : m[4];
        const have = state.files.has(path) ? sha256(state.files.get(path)!) : 'none';
        if (have !== want) return { stdout: `DEVPULSE_DRIFT ${have}\n`, code: 91 };
        if (state.testFails) return { stdout: 'nginx: [emerg] unknown directive "bogus"\nnginx: configuration file /etc/nginx/nginx.conf test failed\nDEVPULSE_RESTORED\n', code: 92 };
        const linksTo = (p: string) => [...state.links].filter(([, t]) => t === p).map(([l]) => l);
        if (change === 'write') {
          state.files.set(path, e.stdin.toString('utf8'));
          if (extra) state.links.set(extra, path);
        } else if (change === 'delete') {
          state.files.delete(path);
          linksTo(path).forEach((l) => state.links.delete(l));
        } else if (change === 'link') state.links.set(extra, path);
        else if (change === 'unlink') linksTo(path).forEach((l) => state.links.delete(l));
        else if (change === 'rename') {
          state.files.set(extra, state.files.get(path)!);
          state.files.delete(path);
        }
        return { stdout: `Wrote ${path}\n$ nginx -t\nnginx: configuration file /etc/nginx/nginx.conf test is successful\nReloaded nginx\n` };
      }
      return undefined;
    },
  };
  return state;
}

const PAGE_RULES = (html: string) => {
  expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
  expect(html).not.toMatch(/\son[a-z]+=/i);
  expect(html).not.toMatch(/\sstyle=/i);
};

describe('Nginx and certbot (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let servers: Model<ServerDocument>;
  let sites: Model<NginxSiteDocument>;
  let certs: Model<CertificateDocument>;
  let connection: Connection;
  let fake: FakeSshServer;
  const host = nginxHost();
  let serverId: string;

  const cleanup = async () => {
    const ids = (await servers.find({ name: { $regex: `^${PREFIX}` } }).lean()).map((s) => s._id);
    await sites.deleteMany({ serverId: { $in: ids } });
    await certs.deleteMany({ serverId: { $in: ids } });
    await servers.deleteMany({ _id: { $in: ids } });
    await connection.collection('services').deleteMany({ name: { $regex: `^${PREFIX}` } });
    await app.get(getModelToken('SshKey')).deleteMany({ name: { $regex: `^${PREFIX}` } });
  };
  const site = (path: string) => sites.findOne({ serverId, path }).lean();
  const post = (url: string, body: Record<string, string> = {}) => agent.post(url).type('form').send({ _csrf: csrf, ...body });

  beforeAll(async () => {
    app = await createTestApp();
    ({ agent, csrf } = await loginAdmin(app));
    servers = app.get(getModelToken(Server.name));
    sites = app.get(getModelToken(NginxSite.name));
    certs = app.get(getModelToken(Certificate.name));
    connection = app.get(getConnectionToken());
    await cleanup();

    const key = await app.get(SshKeysService).generate(`${PREFIX}key`);
    fake = await startFakeSshServer({ authorizedKeys: [await app.get(SshKeysService).privateKey(key._id.toString())], handler: host.handler });
    serverId = (await servers.create({
      name: `${PREFIX}edge`, host: fake.host, port: fake.port, username: 'root', sshKeyId: key._id, roles: ['run'],
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: fake.fingerprint },
    }))._id.toString();
    await connection.collection('services').insertOne({ name: `${PREFIX}API`, domains: ['api.school.test'] });

    host.files.set(`${AVAIL}/api.school.test`, 'server {\n    listen 80;\n    server_name api.school.test;\n    location / { proxy_pass http://127.0.0.1:3001; }\n}\n');
    host.links.set(`${ENABLED}/api.school.test`, `${AVAIL}/api.school.test`);
    host.files.set(`${AVAIL}/old`, 'server { listen 80; server_name old.school.test; }\n');
    host.files.set(`${CONFD}/static.conf`, 'server { listen 80; server_name www.school.test; root /var/www/school; }\n');
    host.certs.push({ name: 'www.school.test', domains: ['www.school.test'], expires: '2026-12-20 00:00:00+00:00' });
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await fake?.close();
  }, LONG);

  it('scans files, works out what is enabled, links Services by domain and reads certificates', async () => {
    const res = await post('/admin/nginx/scan', { serverId });
    expect(res.status).toBe(302);
    const api = await site(`${AVAIL}/api.school.test`);
    expect(api).toMatchObject({ enabled: true, enabledBy: [`${ENABLED}/api.school.test`], serverNames: ['api.school.test'], proxyPass: ['http://127.0.0.1:3001'] });
    expect(api!.serviceId).toBeTruthy();
    expect((await site(`${AVAIL}/old`))!.enabled).toBe(false);
    expect((await site(`${CONFD}/static.conf`))).toMatchObject({ enabled: true, root: '/var/www/school' });
    expect(await certs.countDocuments({ serverId })).toBe(1);
    expect((await servers.findById(serverId).lean())!.nginxScan).toMatchObject({ ok: true, certbot: true });

    const page = await agent.get(`/admin/nginx?serverId=${serverId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('api.school.test');
    expect(page.text).toContain('http://127.0.0.1:3001');
    expect(page.text).toMatch(/Expires in \d+ day/); // under 21 days left
    PAGE_RULES(page.text);
  }, LONG);

  it('creates a site from a template: preview, then save, write and link', async () => {
    const form = { serverId, template: 'proxy', dir: AVAIL, fileName: '', enable: '1', domains: 'admin.school.test', port: '3002', maxBodySize: '10m' };
    const preview = await post('/admin/nginx/new', { ...form, action: 'preview' });
    expect(preview.status).toBe(200);
    expect(preview.text).toContain('proxy_pass http://127.0.0.1:3002;');
    expect(preview.text).toContain(`${PREFIX}edge`);
    PAGE_RULES(preview.text);

    const bad = await post('/admin/nginx/new', { ...form, domains: 'admin.school.test; include x', action: 'preview' });
    expect(bad.text).toContain('is not a domain name');

    fake.reset();
    const content = '# edited\nserver { listen 80; server_name admin.school.test; location / { proxy_pass http://127.0.0.1:3002; } }\n';
    const saved = await post('/admin/nginx/new', { ...form, content, action: 'save' });
    expect(saved.status).toBe(302);
    const created = await site(`${AVAIL}/admin.school.test`);
    expect(saved.headers.location).toBe(`/admin/nginx/sites/${created!._id}`);
    expect(created).toMatchObject({ enabled: true, content });
    const write = fake.find(' sh write ')[0];
    expect(write.command).toMatch(/ sh write \/etc\/nginx\/sites-available\/admin\.school\.test none \/etc\/nginx\/sites-enabled\/admin\.school\.test$/);
    expect(write.stdin.toString()).toBe(content);

    const again = await post('/admin/nginx/new', { ...form, content, action: 'save' });
    expect(again.status).toBe(200);
    expect(again.text).toContain('already exists on the server');

    const show = await agent.get(saved.headers.location);
    expect(show.text).toContain('Created /etc/nginx/sites-available/admin.school.test');
    PAGE_RULES(show.text);
  }, LONG);

  it('edits a site: a failed nginx -t keeps the old file and the draft; a change on the server is refused', async () => {
    const api = (await site(`${AVAIL}/api.school.test`))!;
    const before = host.files.get(api.path);
    host.testFails = true;
    const failed = await post(`/admin/nginx/sites/${api._id}`, { content: 'bogus;\n' });
    host.testFails = false;
    expect(failed.status).toBe(302);
    expect(host.files.get(api.path)).toBe(before);
    const page = await agent.get(`/admin/nginx/sites/${api._id}`);
    expect(page.text).toContain('unknown directive');
    expect(page.text).toContain('bogus;'); // the draft is kept

    const ok = await post(`/admin/nginx/sites/${api._id}`, { content: before!.replace('3001', '3005') });
    expect(ok.status).toBe(302);
    expect(host.files.get(api.path)).toContain('3005');
    expect((await site(api.path))!.proxyPass).toEqual(['http://127.0.0.1:3005']);

    host.files.set(api.path, `${host.files.get(api.path)}# hand edit\n`);
    await post(`/admin/nginx/sites/${api._id}`, { content: 'server {}\n' });
    const refused = await agent.get(`/admin/nginx/sites/${api._id}`);
    expect(refused.text).toContain('changed on the server since the last scan');
    expect(host.files.get(api.path)).toContain('# hand edit');
    await post('/admin/nginx/scan', { serverId });
  }, LONG);

  it('enables, disables and deletes', async () => {
    const old = (await site(`${AVAIL}/old`))!;
    await post(`/admin/nginx/sites/${old._id}/enable`);
    expect(host.links.get(`${ENABLED}/old`)).toBe(`${AVAIL}/old`);
    expect((await site(old.path))!.enabled).toBe(true);
    await post(`/admin/nginx/sites/${old._id}/disable`);
    expect(host.links.has(`${ENABLED}/old`)).toBe(false);

    const conf = (await site(`${CONFD}/static.conf`))!;
    await post(`/admin/nginx/sites/${conf._id}/disable`);
    expect(host.files.has(`${CONFD}/static.conf.disabled`)).toBe(true);
    const disabled = (await site(`${CONFD}/static.conf.disabled`))!;
    expect(disabled.enabled).toBe(false);
    await post(`/admin/nginx/sites/${disabled._id}/enable`);
    expect(host.files.has(`${CONFD}/static.conf`)).toBe(true);

    const del = await post(`/admin/nginx/sites/${old._id}/delete`);
    expect(del.headers.location).toBe(`/admin/nginx?serverId=${serverId}`);
    expect(host.files.has(`${AVAIL}/old`)).toBe(false);
    expect(await site(`${AVAIL}/old`)).toBeNull();
  }, LONG);

  it('runs certbot in the background with live output, and holds the server lock meanwhile', async () => {
    const api = (await site(`${AVAIL}/api.school.test`))!;
    host.certbotDelayMs = 1500;
    const res = await post('/admin/nginx/certificates/issue', { serverId, siteId: api._id.toString(), domains: 'api.school.test', email: 'ops@school.test', redirect: '1' });
    expect(res.status).toBe(302);
    const opUrl = res.headers.location;
    expect(opUrl).toMatch(/^\/admin\/nginx\/ops\/[a-f0-9]{16}$/);

    // Another change on the same server waits for certbot
    await post(`/admin/nginx/sites/${api._id}/disable`);
    expect((await agent.get(`/admin/nginx/sites/${api._id}`)).text).toContain('Another nginx or certbot change is running');

    const page = await agent.get(opUrl);
    expect(page.text).toContain('Get a certificate for api.school.test');
    PAGE_RULES(page.text);
    const stream = await agent.get(`${opUrl}/stream`).buffer(true).parse((r, cb) => {
      let text = '';
      r.on('data', (c: Buffer) => (text += c.toString()));
      r.on('end', () => cb(null, text));
    });
    expect(stream.body).toContain('Successfully deployed certificate');
    expect(stream.body).toContain('event: end');
    expect(fake.find('certbot --nginx')[0].command).toBe(
      'certbot --nginx --non-interactive --agree-tos -m ops@school.test --cert-name api.school.test -d api.school.test --redirect',
    );
    await waitFor(async () => (await certs.countDocuments({ serverId, name: 'api.school.test' })) === 1);
    expect((await agent.get(opUrl)).text).toContain('Succeeded');
    host.certbotDelayMs = 0;

    const cert = (await certs.findOne({ serverId, name: 'api.school.test' }).lean())!;
    const dry = await post(`/admin/nginx/certificates/${cert._id}/renew`, { dryRun: '1' });
    await waitFor(async () => (await agent.get(dry.headers.location)).text.includes('Succeeded'));
    expect(fake.find('--dry-run').length).toBe(1);

    const bad = await post('/admin/nginx/certificates/issue', { serverId, domains: '*.school.test', email: 'ops@school.test' });
    expect(bad.headers.location).toBe(`/admin/nginx?serverId=${serverId}`);
    expect((await agent.get(bad.headers.location)).text).toContain('plain domain names');
  }, LONG);

  it('needs a login and a CSRF token', async () => {
    const anon = await request(app.getHttpServer()).get('/admin/nginx');
    expect(anon.status).toBe(302);
    const noCsrf = await agent.post('/admin/nginx/scan').type('form').send({ serverId });
    expect(noCsrf.status).toBe(403);
  }, LONG);
});
