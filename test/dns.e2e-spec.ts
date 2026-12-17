import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import request from 'supertest';
import { createTestApp, loginAdmin, type Agent } from './support/test-app';
import { CloudflareToken, CloudflareTokenDocument } from '../src/modules/dns/schemas/cloudflare-token.schema';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';
import { Service, ServiceDocument } from '../src/modules/services/schemas/service.schema';
import { Project } from '../src/modules/projects/schemas/project.schema';
import { ProjectsService } from '../src/modules/projects/projects.service';

/**
 * DNS pages against a stand-in Cloudflare API that keeps zones and records
 * in memory and records every request.
 */
const PREFIX = 'e2e-dns-';
const GOOD = `cfut_${randomBytes(16).toString('hex')}`;
const ZONE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1';
const PENDING = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2';
const LONG = 60000;
const hex = () => randomBytes(16).toString('hex');

interface FakeRecord { id: string; type: string; name: string; content: string; ttl: number; proxied?: boolean; proxiable?: boolean; priority?: number; comment?: string | null }
interface Seen { method: string; path: string; auth: string; body: any }

function fakeCloudflare() {
  const state = {
    revoked: false,
    seen: [] as Seen[],
    zones: [
      { id: ZONE, name: 'school.com', status: 'active', account: { id: 'acc1', name: 'Jatri' }, plan: { name: 'Free Website' } },
      { id: PENDING, name: 'pending.dev', status: 'pending', account: { id: 'acc1', name: 'Jatri' } },
    ],
    records: new Map<string, FakeRecord[]>([
      [ZONE, [
        { id: hex(), type: 'A', name: 'school.com', content: '203.0.113.5', ttl: 1, proxied: true, proxiable: true },
        { id: hex(), type: 'CNAME', name: 'www.school.com', content: 'school.com', ttl: 1, proxied: false, proxiable: true, comment: 'website' },
        { id: hex(), type: 'TXT', name: '_dmarc.school.com', content: '"v=DMARC1; p=none"', ttl: 3600, proxied: false, proxiable: false },
        { id: hex(), type: 'SRV', name: '_sip._tcp.school.com', content: '1 5060 sip.school.com', ttl: 3600, proxiable: false },
      ]],
      [PENDING, []],
    ]),
  };
  const send = (res: http.ServerResponse, status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const fail = (res: http.ServerResponse, status: number, code: number, message: string) => send(res, status, { success: false, errors: [{ code, message }], result: null });

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const path = url.pathname.replace(/^\/client\/v4/, '');
      const body = raw ? JSON.parse(raw) : undefined;
      state.seen.push({ method: req.method!, path, auth: String(req.headers.authorization), body });
      if (req.headers.authorization !== `Bearer ${GOOD}` || state.revoked) return fail(res, 403, 10000, 'Authentication error');

      const page = { page: 1, per_page: 100, total_pages: 1 };
      if (path === '/zones' && req.method === 'GET') return send(res, 200, { success: true, result: state.zones, result_info: page });
      const m = /^\/zones\/([a-f0-9]{32})(?:\/dns_records(?:\/([a-f0-9]{32}))?)?$/.exec(path);
      const zone = m && state.zones.find((z) => z.id === m[1]);
      if (!m || !zone) return fail(res, 404, 7003, 'Could not route');
      const list = state.records.get(zone.id)!;
      if (!path.includes('/dns_records')) return send(res, 200, { success: true, result: zone });
      if (!m[2] && req.method === 'GET') return send(res, 200, { success: true, result: list, result_info: page });
      if (!m[2] && req.method === 'POST') {
        if (list.some((r) => r.type === body.type && r.name === body.name && r.content === body.content)) return fail(res, 400, 81057, 'Record already exists.');
        const rec = { id: hex(), proxiable: ['A', 'AAAA', 'CNAME'].includes(body.type), ...body };
        list.push(rec);
        return send(res, 200, { success: true, result: rec });
      }
      const i = list.findIndex((r) => r.id === m[2]);
      if (i === -1) return fail(res, 404, 81044, 'Record does not exist.');
      if (req.method === 'GET') return send(res, 200, { success: true, result: list[i] });
      if (req.method === 'PUT') {
        list[i] = { ...list[i], ...body, id: list[i].id };
        return send(res, 200, { success: true, result: list[i] });
      }
      if (req.method === 'DELETE') {
        list.splice(i, 1);
        return send(res, 200, { success: true, result: { id: m[2] } });
      }
      return fail(res, 405, 10000, 'Method not allowed');
    });
  });
  return { state, server };
}

describe('DNS with Cloudflare (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let tokens: Model<CloudflareTokenDocument>;
  let servers: Model<ServerDocument>;
  let services: Model<ServiceDocument>;
  const cf = fakeCloudflare();
  let web1: Types.ObjectId;
  let web2: Types.ObjectId;
  let tokenId = '';
  const zoneUrl = () => `/admin/dns/${tokenId}/zones/${ZONE}`;
  const records = () => cf.state.records.get(ZONE)!;
  const writes = () => cf.state.seen.filter((s) => s.method !== 'GET');
  const followFlash = async () => (await agent.get('/admin/dns')).text;

  const cleanup = async () => {
    await tokens.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await servers.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await services.deleteMany({ name: { $regex: `^${PREFIX}` } });
    const project = await app.get(getModelToken(Project.name)).findOne({ slug: 'e2e-dns' });
    if (project) await app.get(ProjectsService).delete(project._id.toString());
  };

  beforeAll(async () => {
    await new Promise<void>((r) => cf.server.listen(0, '127.0.0.1', () => r()));
    const { port } = cf.server.address() as AddressInfo;
    app = await createTestApp({ CLOUDFLARE_API_URL: `http://127.0.0.1:${port}/client/v4` });
    ({ agent, csrf } = await loginAdmin(app));
    tokens = app.get(getModelToken(CloudflareToken.name));
    servers = app.get(getModelToken(Server.name));
    services = app.get(getModelToken(Service.name));
    await cleanup();
    web1 = (await servers.create({ name: `${PREFIX}web-1`, host: '203.0.113.9', port: 22, username: 'deploy', sshKeyId: new Types.ObjectId(), roles: ['run'] }))._id;
    web2 = (await servers.create({ name: `${PREFIX}web-2`, host: '203.0.113.10', port: 22, username: 'deploy', sshKeyId: new Types.ObjectId(), roles: ['run'] }))._id;
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await new Promise((r) => cf.server.close(r));
  }, LONG);

  it('adds a token only after Cloudflare accepts it, and never shows or stores it in clear', async () => {
    const bad = await agent.post('/admin/dns/tokens').type('form').send({ _csrf: csrf, name: `${PREFIX}Jatri`, token: `cfut_${'x'.repeat(32)}` });
    expect(bad.status).toBe(302);
    expect(await tokens.countDocuments({ name: `${PREFIX}Jatri` })).toBe(0);
    const afterBad = await followFlash();
    expect(afterBad).toContain('Cloudflare refused the token: Authentication error (10000)');
    expect(afterBad).toContain(`value="${PREFIX}Jatri"`); // the name is kept, the token is not
    expect(afterBad).not.toContain('x'.repeat(32));

    await agent.post('/admin/dns/tokens').type('form').send({ _csrf: csrf, name: `${PREFIX}Jatri`, token: GOOD });
    const doc = await tokens.findOne({ name: `${PREFIX}Jatri` }).lean();
    expect(doc).toBeTruthy();
    tokenId = doc!._id.toString();
    expect(doc!.tokenEncrypted).not.toContain(GOOD);
    expect(doc!.tokenHint).toBe(GOOD.slice(-4));
    expect(doc!.lastCheck).toMatchObject({ ok: true, zones: 2 });

    const page = await agent.get('/admin/dns');
    expect(page.text).toContain('can manage 2 zones');
    expect(page.text).toContain(`href="/admin/dns/${tokenId}/zones/${ZONE}">school.com</a>`);
    expect(page.text).toMatch(/is-warn[^>]*>Pending nameservers/);
    expect(page.text).not.toContain(GOOD);
    expect(cf.state.seen.every((s) => !s.path.includes(GOOD) && !JSON.stringify(s.body ?? '').includes(GOOD))).toBe(true);
  });

  it('lists a zone’s records with short names, proxy status and filters', async () => {
    const page = await agent.get(zoneUrl());
    expect(page.status).toBe(200);
    expect(page.text).toContain('<span class="mono sm">@</span>');
    expect(page.text).toContain('<span class="mono sm">www</span>');
    expect(page.text).toMatch(/is-live[^>]*>Proxied/);
    expect(page.text).toMatch(/is-off[^>]*>DNS only/);
    expect(page.text).toContain('Edit in Cloudflare'); // SRV
    expect(page.text).toContain('<option value="203.0.113.9">e2e-dns-web-1</option>');
    expect(page.text).toContain('https://dash.cloudflare.com/acc1/school.com/dns/records');

    const txt = await agent.get(`${zoneUrl()}?type=TXT`);
    expect(txt.text).toContain('_dmarc');
    expect(txt.text).not.toContain('<span class="mono sm">www</span>');
    const search = await agent.get(`${zoneUrl()}?q=website`);
    expect(search.text).toContain('<span class="mono sm">www</span>');
    expect(search.text).not.toContain('_dmarc');
  });

  it('checks records before sending them, and shows Cloudflare’s own errors', async () => {
    const before = writes().length;
    await agent.post(`${zoneUrl()}/records`).type('form').send({ _csrf: csrf, type: 'A', name: 'app', content: 'not-an-ip', ttl: '1', proxied: 'on' });
    expect(writes().length).toBe(before);
    const kept = await agent.get(zoneUrl());
    expect(kept.text).toContain('An A record points to an IPv4 address');
    expect(kept.text).toContain('value="not-an-ip"');

    await agent.post(`${zoneUrl()}/records`).type('form').send({ _csrf: csrf, type: 'A', name: 'app', content: '203.0.113.9', ttl: '300', proxied: 'on', comment: 'web-1' });
    expect(writes().at(-1)).toMatchObject({
      method: 'POST', path: `/zones/${ZONE}/dns_records`,
      body: { type: 'A', name: 'app.school.com', content: '203.0.113.9', ttl: 1, proxied: true, comment: 'web-1' },
    });
    expect((await agent.get(zoneUrl())).text).toContain('Added A app.school.com.');

    await agent.post(`${zoneUrl()}/records`).type('form').send({ _csrf: csrf, type: 'MX', name: '@', content: 'mail.school.com', priority: '10', ttl: '3600', proxied: 'on' });
    expect(writes().at(-1)!.body).toEqual({ type: 'MX', name: 'school.com', content: 'mail.school.com', ttl: 3600, priority: 10, comment: '' });

    await agent.post(`${zoneUrl()}/records`).type('form').send({ _csrf: csrf, type: 'A', name: 'app', content: '203.0.113.9', ttl: '1', proxied: 'on' });
    expect((await agent.get(zoneUrl())).text).toContain('Cloudflare: Record already exists. (81057)');
  });

  it('edits a record (its type stays) and deletes one', async () => {
    const app1 = records().find((r) => r.name === 'app.school.com')!;
    const edit = await agent.get(`${zoneUrl()}/records/${app1.id}`);
    expect(edit.status).toBe(200);
    expect(edit.text).toContain('value="app"');
    expect(edit.text).toMatch(/name="proxied" value="on" checked/);

    await agent.post(`${zoneUrl()}/records/${app1.id}`).type('form').send({ _csrf: csrf, type: 'TXT', name: 'app', content: '203.0.113.10', ttl: '300' });
    expect(writes().at(-1)).toMatchObject({ method: 'PUT', path: `/zones/${ZONE}/dns_records/${app1.id}`, body: { type: 'A', content: '203.0.113.10', proxied: false, ttl: 300 } });

    const srv = records().find((r) => r.type === 'SRV')!;
    const srvEdit = await agent.get(`${zoneUrl()}/records/${srv.id}`);
    expect(srvEdit.headers.location).toBe(zoneUrl());

    await agent.post(`${zoneUrl()}/records/${app1.id}/delete`).type('form').send({ _csrf: csrf });
    expect(writes().at(-1)).toMatchObject({ method: 'DELETE', path: `/zones/${ZONE}/dns_records/${app1.id}` });
    expect(records().some((r) => r.id === app1.id)).toBe(false);
    expect((await agent.get(zoneUrl())).text).toContain('Deleted A app.school.com.');
  });

  it('needs a login and the CSRF token; pages have no inline scripts or styles', async () => {
    const before = writes().length;
    expect((await agent.post(`${zoneUrl()}/records`).type('form').send({ type: 'A', name: 'x', content: '203.0.113.1' })).status).toBe(403);
    expect((await agent.post(`/admin/dns/tokens/${tokenId}/delete`).type('form').send({})).status).toBe(403);
    expect(writes().length).toBe(before);
    const anon = await request(app.getHttpServer()).get('/admin/dns');
    expect(anon.status).toBe(302);
    expect(anon.headers.location).toBe('/admin/login');

    const www = records().find((r) => r.name === 'www.school.com')!;
    for (const url of ['/admin/dns', zoneUrl(), `${zoneUrl()}/records/${www.id}`]) {
      const res = await agent.get(url);
      expect(res.status).toBe(200);
      expect(res.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(res.text).not.toMatch(/\son[a-z]+=/i);
      expect(res.text).not.toMatch(/\sstyle=/i);
      expect(res.text).not.toContain(GOOD);
    }
    const bogus = await agent.get(`/admin/dns/${tokenId}/zones/..%2F..%2Fuser`);
    expect(bogus.status).toBe(302);
  });

  it("shows on the Service page where each domain points, and fixes it in one step", async () => {
    const { project } = await app.get(ProjectsService).create({ name: `${PREFIX}School`, slug: 'e2e-dns' });
    const svc = await services.create({
      projectId: project._id, name: `${PREFIX}API`, slug: 'api', compose: 'services: {}',
      repo: { url: 'git@github.com:jatri/school.git', branch: 'main', sshKeyId: new Types.ObjectId() },
      build: { serverId: web1 }, runServerIds: [web1],
      domains: ['school.com', 'api.school.com', 'www.school.com', 'shop.other.org'],
    });
    const overview = async () => (await agent.get(`/admin/services/${svc._id}`)).text;
    const rowOf = (html: string, domain: string) => html.slice(html.indexOf(`data-domain="${domain}"`), html.indexOf('</li>', html.indexOf(`data-domain="${domain}"`)));
    const fix = (domain: string, kind: string) => agent.post(`/admin/services/${svc._id}/dns`).type('form').send({ _csrf: csrf, domain, fix: kind });

    let page = await overview();
    expect(rowOf(page, 'school.com')).toMatch(/is-warn[^>]*>Points elsewhere/);
    expect(rowOf(page, 'school.com')).toContain('A 203.0.113.5 is not a run server');
    expect(page).toContain(`Point school.com to ${PREFIX}web-1?`);
    expect(rowOf(page, 'api.school.com')).toMatch(/is-error[^>]*>No record/);
    expect(rowOf(page, 'api.school.com')).toContain(`Point to ${PREFIX}web-1</button>`);
    expect(rowOf(page, 'www.school.com')).toMatch(/is-off[^>]*>Via CNAME/);
    expect(rowOf(page, 'shop.other.org')).toMatch(/is-off[^>]*>Not in Cloudflare/);
    expect(rowOf(page, 'api.school.com')).toContain(`/admin/dns/${tokenId}/zones/${ZONE}?q=api.school.com`);

    // No record: add one for the run server, DNS only
    await fix('api.school.com', 'add');
    expect(writes().at(-1)).toMatchObject({
      method: 'POST', path: `/zones/${ZONE}/dns_records`,
      body: { type: 'A', name: 'api.school.com', content: '203.0.113.9', ttl: 1, proxied: false, comment: `Dev Pulse: ${PREFIX}API` },
    });
    page = await overview();
    expect(page).toContain(`api.school.com now points to ${PREFIX}web-1.`);
    expect(rowOf(page, 'api.school.com')).toMatch(/is-live[^>]*>Points here/);

    // A fix that no longer applies is refused, and nothing is sent
    const before = writes().length;
    await fix('api.school.com', 'add');
    expect(writes().length).toBe(before);
    expect(await overview()).toContain('api.school.com changed since the page loaded');
    await fix('evil.com', 'add');
    expect(await overview()).toContain('That domain is not one of this Service&#39;s domains');
    expect((await agent.post(`/admin/services/${svc._id}/dns`).type('form').send({ domain: 'school.com', fix: 'update' })).status).toBe(403);
    expect(writes().length).toBe(before);

    // Points elsewhere: move the one record, keeping its proxy setting
    const apex = records().find((r) => r.type === 'A' && r.name === 'school.com')!;
    await fix('school.com', 'update');
    expect(writes().at(-1)).toMatchObject({ method: 'PUT', path: `/zones/${ZONE}/dns_records/${apex.id}`, body: { type: 'A', name: 'school.com', content: '203.0.113.9', proxied: true, ttl: 1 } });
    expect(rowOf(await overview(), 'school.com')).toMatch(/is-live[^>]*>Points here/);

    // A second run server: the records now miss it
    await services.updateOne({ _id: svc._id }, { $set: { runServerIds: [web1, web2] } });
    page = await overview();
    expect(rowOf(page, 'api.school.com')).toMatch(/is-warn[^>]*>Points to 1 of 2 servers/);
    expect(rowOf(page, 'api.school.com')).toContain(`Add ${PREFIX}web-2</button>`);
    await fix('api.school.com', 'add');
    expect(writes().at(-1)!.body).toMatchObject({ type: 'A', name: 'api.school.com', content: '203.0.113.10' });
    expect(rowOf(await overview(), 'api.school.com')).toMatch(/is-live[^>]*>Points here/);
  });

  it('shows why a token stopped working, and removes it', async () => {
    cf.state.revoked = true;
    const page = await agent.get('/admin/dns');
    cf.state.revoked = false;
    expect(page.text).toMatch(/is-error[^>]*>Not working/);
    expect(page.text).toContain('Cloudflare refused the token');
    expect((await tokens.findById(tokenId).lean())!.lastCheck).toMatchObject({ ok: false });

    await agent.post(`/admin/dns/tokens/${tokenId}/delete`).type('form').send({ _csrf: csrf });
    expect(await tokens.countDocuments({ _id: tokenId })).toBe(0);
    expect(await followFlash()).toContain('removed from Dev Pulse');

    // Without this token the Service page says how to turn the check on. (The
    // test database may hold other tokens, which can't reach this stand-in.)
    const svc = await services.findOne({ name: `${PREFIX}API` }).lean();
    const svcPage = (await agent.get(`/admin/services/${svc!._id}`)).text;
    if ((await tokens.countDocuments()) === 0) {
      expect(svcPage).toContain('Add a Cloudflare token</a> to see where these domains point');
    } else {
      expect(svcPage).toMatch(/data-domain="api\.school\.com"[\s\S]*?Not in Cloudflare/);
    }
  });
});
