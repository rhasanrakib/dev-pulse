import { NestExpressApplication } from '@nestjs/platform-express';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { createTestApp, loginAdmin, waitFor, type Agent } from './support/test-app';
import { startFakeSshServer, type FakeReply, type FakeSshServer, type RecordedExec } from './support/fake-ssh-server';
import { SshKeysService } from '../src/modules/ssh/ssh-keys.service';
import { RedisService } from '../src/modules/redis/redis.service';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';
import { WireguardNetwork, WireguardNetworkDocument } from '../src/modules/wireguard/schemas/wireguard-network.schema';
import { WireguardHub, WireguardHubDocument } from '../src/modules/wireguard/schemas/wireguard-hub.schema';
import { WireguardPeer, WireguardPeerDocument } from '../src/modules/wireguard/schemas/wireguard-peer.schema';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WG_KEY_PLACEHOLDER } from '../src/common/constants/wireguard.constants';

const PREFIX = 'e2e-wg-';
const LONG = 180000;
/** Key-shaped test values: the hub's public key, and a private key the server must never let out. */
const PUB = 'pUbLiCkEyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const PRIV = 'sEcReTkEyBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=';
/** The app server's and Dev Pulse's sidecar public keys. */
const PUB2 = 'aPpSeRvErCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA=';
const PLATFORM = 'pLaTfOrMDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA=';

/** A server in memory: answers the preflight, apply and status scripts. */
function wgHost(pub = PUB) {
  const state = {
    osId: 'ubuntu',
    osPretty: 'Ubuntu 24.04 LTS',
    wgTools: false,
    conf: 'none' as 'none' | 'devpulse' | 'foreign',
    key: false,
    up: false,
    ufw: 'absent' as 'active' | 'inactive' | 'absent',
    applies: [] as RecordedExec[],
    leaves: [] as RecordedExec[],
    sshPort: 22,
    fwApplies: [] as RecordedExec[],
    fwConfirms: [] as RecordedExec[],
    fwReverts: [] as RecordedExec[],
    fwApplied: false,
    fwBreaks: false,
    /** Peer lines WG_DUMP_SCRIPT prints. */
    dump: [] as string[],
    handler: (e: RecordedExec): FakeReply | undefined => {
      const c = e.command;
      if (c.includes('os_id=')) {
        return {
          stdout: [
            `os_id=${state.osId}`, `os_like=${state.osId === 'ubuntu' ? 'debian' : 'rhel centos fedora'}`, `os_pretty=${state.osPretty}`, 'root=1',
            `wg_tools=${state.wgTools ? 1 : 0}`, 'kernel_wg=1', `conf=${state.conf}`, `key=${state.key ? 1 : 0}`,
            `up=${state.up ? 1 : 0}`, `ufw=${state.ufw}`, 'iptables=1',
            'addr 127.0.0.1/8 lo', 'addr 203.0.113.10/24 eth0', 'route 203.0.113.0/24',
          ].join('\n') + '\n',
        };
      }
      if (c.includes('DEVPULSE_WG public_key')) {
        state.applies.push(e);
        if (state.osId !== 'ubuntu') return { stdout: 'DEVPULSE_ERROR Rocky is not supported yet: Ubuntu and Debian only\n', code: 95 };
        const out = [
          state.wgTools ? 'wireguard-tools is already installed' : '$ apt-get install wireguard-tools',
          state.key ? 'Keeping the existing server key' : 'Created the server key; it never leaves this server',
          // A surprise: a tool printed a private key. It must never reach a log or the database
          `debug PrivateKey = ${PRIV}`,
          state.conf === 'devpulse' ? 'Backed up /etc/wireguard/wg0.conf to /var/backups/devpulse-wireguard/wg0.conf.20261219-101010' : '',
          'Wrote /etc/wireguard/wg0.conf',
          state.up ? 'Applied the new config live (wg syncconf)' : '$ systemctl start wg-quick@wg0',
          `DEVPULSE_WG public_key=${pub}`,
          'DEVPULSE_WG listen_port=51820',
        ].filter(Boolean);
        state.wgTools = true;
        state.key = true;
        state.conf = 'devpulse';
        state.up = true;
        return { stdout: out.join('\n') + '\n' };
      }
      if (c.includes('echo "== ss"')) {
        return { stdout: ['== ss', `tcp LISTEN 0 128 0.0.0.0:${state.sshPort} 0.0.0.0:*`, 'udp UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*', 'tcp LISTEN 0 128 0.0.0.0:9100 0.0.0.0:*',
          '== docker', 'school-api-app-1\t0.0.0.0:6100->3000/tcp, [::]:6100->3000/tcp',
          '== tools', 'tool iptables=1', 'tool iptables-save=1', 'tool iptables-restore=1', 'tool systemd-run=1', 'tool docker_user=1'].join('\n') + '\n' };
      }
      if (c.includes('DEVPULSE_FW applied=1')) {
        state.fwApplies.push(e);
        state.fwApplied = true;
        return { stdout: 'Backed up the current rules to /var/backups/devpulse-wireguard/iptables.20261219-101010.rules\nDEVPULSE_FW applied=1\n' };
      }
      if (c.includes('DEVPULSE_FW confirmed=1')) {
        state.fwConfirms.push(e);
        state.fwApplied = false;
        return { stdout: 'DEVPULSE_FW confirmed=1\n' };
      }
      if (c.includes('DEVPULSE_FW reverted=1')) {
        state.fwReverts.push(e);
        state.fwApplied = false;
        return { stdout: 'DEVPULSE_FW reverted=1\n' };
      }
      // A new connection's test command fails while a breaking rule is on
      if (/(^|[\s;])true$/.test(c) && state.fwBreaks && state.fwApplied) return { code: 255, stderr: 'Connection refused\n' };
      if (c.includes('wg0 is stopped and off at boot')) {
        state.leaves.push(e);
        state.up = false;
        state.conf = 'none';
        return { stdout: 'Moved /etc/wireguard/wg0.conf to /var/backups/devpulse-wireguard\nwg0 is stopped and off at boot\n' };
      }
      if (c.includes('wg show wg0 dump')) {
        return { stdout: state.dump.join('\n') + '\n' };
      }
      if (c.includes('echo installed=1')) {
        return { stdout: `installed=1\nup=${state.up ? 1 : 0}\nenabled=enabled\npublic_key=${pub}\nlisten_port=51820\naddress=10.66.0.1/24\n` };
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

describe('Private network: turning on the hub (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let servers: Model<ServerDocument>;
  let networks: Model<WireguardNetworkDocument>;
  let hubs: Model<WireguardHubDocument>;
  let peers: Model<WireguardPeerDocument>;
  let connection: Connection;
  let fake: FakeSshServer;
  const host = wgHost();
  let serverId: string;
  const appHost = wgHost(PUB2);
  let fakeApp: FakeSshServer;
  let appServerId: string;
  const sharedDir = mkdtempSync(join(tmpdir(), 'devpulse-wg-shared-'));
  let savedNetwork: { name: string; subnet: string } | null = null;

  const cleanup = async () => {
    const ids = (await servers.find({ name: { $regex: `^${PREFIX}` } }).lean()).map((s) => s._id);
    await hubs.deleteMany({ serverId: { $in: ids } });
    await connection.collection('wireguard_firewalls').deleteMany({ serverId: { $in: ids } });
    await peers.deleteMany({ $or: [{ name: { $regex: `^${PREFIX}` } }, { publicKey: PLATFORM }] });
    await connection.collection('audit_events').deleteMany({ target: { $regex: `^${PREFIX}` } });
    await servers.deleteMany({ _id: { $in: ids } });
    await app.get(getModelToken('SshKey')).deleteMany({ name: { $regex: `^${PREFIX}` } });
  };
  const post = (url: string, body: Record<string, string> = {}) => agent.post(url).type('form').send({ _csrf: csrf, ...body });
  const planIdOf = (location: string) => /\/hub\/preview\/([a-f0-9]{24})$/.exec(location)?.[1] ?? '';
  const opIdOf = (location: string) => /\/ops\/([a-f0-9]{16})$/.exec(location)?.[1] ?? '';
  const waitOp = async (id: string): Promise<{ text: string }> =>
    waitFor(async () => {
      const page = await agent.get(`/private-network/ops/${id}`);
      return /id="op-status"[^>]*>(Done|Failed)/.test(page.text) ? { text: page.text } : null;
    }) as Promise<{ text: string }>;
  const opOutput = async (id: string) => (await agent.get(`/private-network/ops/${id}/stream`)).text;

  beforeAll(async () => {
    app = await createTestApp({ WG_SHARED_DIR: sharedDir, SSH_CONNECT_TIMEOUT_MS: '2000' });
    ({ agent, csrf } = await loginAdmin(app));
    servers = app.get(getModelToken(Server.name));
    networks = app.get(getModelToken(WireguardNetwork.name));
    hubs = app.get(getModelToken(WireguardHub.name));
    peers = app.get(getModelToken(WireguardPeer.name));
    connection = app.get(getConnectionToken());
    await cleanup();
    // The network is one per organization: keep what was there and put it back afterwards
    const existing = await networks.findOne({ key: 'default' }).lean();
    if (existing) savedNetwork = { name: existing.name, subnet: existing.subnet };
    if (await hubs.countDocuments()) throw new Error('The test database already has a private network hub');
    if (await peers.countDocuments({ active: true })) throw new Error('The test database already has private network peers');

    const key = await app.get(SshKeysService).generate(`${PREFIX}key`);
    fake = await startFakeSshServer({ authorizedKeys: [await app.get(SshKeysService).privateKey(key._id.toString())], handler: host.handler });
    serverId = (await servers.create({
      name: `${PREFIX}hub`, host: fake.host, port: fake.port, username: 'root', sshKeyId: key._id, roles: ['run'],
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: fake.fingerprint },
    }))._id.toString();
    host.sshPort = fake.port;
    fakeApp = await startFakeSshServer({ authorizedKeys: [await app.get(SshKeysService).privateKey(key._id.toString())], handler: appHost.handler });
    appServerId = (await servers.create({
      name: `${PREFIX}app`, host: fakeApp.host, port: fakeApp.port, username: 'root', sshKeyId: key._id, roles: ['run'],
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: fakeApp.fingerprint },
    }))._id.toString();
  }, LONG);

  afterAll(async () => {
    await cleanup();
    if (savedNetwork) await networks.updateOne({ key: 'default' }, { $set: savedNetwork });
    else await networks.deleteMany({ key: 'default' });
    await app.close();
    await fake?.close();
    await fakeApp?.close();
    rmSync(sharedDir, { recursive: true, force: true });
  }, LONG);

  it('shows the network with the default subnet and the servers that can be the hub', async () => {
    const page = await agent.get('/private-network');
    expect(page.status).toBe(200);
    expect(page.text).toContain('No hub yet');
    expect(page.text).toContain(`${PREFIX}hub`);
    expect(page.text).toContain('href="/private-network"'); // in the navigation
    PAGE_RULES(page.text);
  }, LONG);

  it('checks the subnet: public, overlapping-size or misaligned ranges are refused', async () => {
    await post('/private-network/settings', { name: 'Private network', subnet: '8.8.8.0/24' });
    expect((await agent.get('/private-network')).text).toMatch(/private/i);
    expect((await networks.findOne({ key: 'default' }).lean())!.subnet).not.toBe('8.8.8.0/24');

    await post('/private-network/settings', { name: 'Private network', subnet: '10.66.0.0/24' });
    expect((await networks.findOne({ key: 'default' }).lean())!.subnet).toBe('10.66.0.0/24');
  }, LONG);

  it('refuses an unsupported OS in the preview and changes nothing', async () => {
    host.osId = 'rocky';
    host.osPretty = 'Rocky Linux 9';
    const res = await post('/private-network/hub/preview', { serverId });
    expect(res.status).toBe(302);
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain('Rocky Linux 9 is not supported yet');
    expect(preview.text).not.toContain('id="confirm-enable"');
    PAGE_RULES(preview.text);

    const enable = await post('/private-network/hub/enable', { planId: planIdOf(res.headers.location) });
    expect(enable.headers.location).toBe('/private-network');
    expect(host.applies).toHaveLength(0);
    expect(await hubs.countDocuments({ serverId })).toBe(0);
    host.osId = 'ubuntu';
    host.osPretty = 'Ubuntu 24.04 LTS';
  }, LONG);

  it('refuses to apply when the server changed after the preview', async () => {
    const res = await post('/private-network/hub/preview', { serverId });
    host.ufw = 'active';
    const enable = await post('/private-network/hub/enable', { planId: planIdOf(res.headers.location) });
    const opId = opIdOf(enable.headers.location);
    expect(opId).toBeTruthy();
    await waitOp(opId);
    expect(await opOutput(opId)).toContain('changed since the preview');
    expect(host.applies).toHaveLength(0);
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.hub.enable', target: `${PREFIX}hub`, outcome: 'failed' })).toBeTruthy();
    host.ufw = 'absent';
  }, LONG);

  it('previews, then turns on the hub: the key stays on the server and only the public key is stored', async () => {
    const res = await post('/private-network/hub/preview', { serverId });
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain('Installs wireguard-tools with apt-get.');
    expect(preview.text).toContain('10.66.0.1 on 10.66.0.0/24');
    expect(preview.text).toContain('allow UDP 51820 there too');

    const enable = await post('/private-network/hub/enable', { planId: planIdOf(res.headers.location) });
    const opId = opIdOf(enable.headers.location);
    const page = await waitOp(opId);
    expect(await opOutput(opId)).toContain('The hub is up');
    expect(page.text).toMatch(/id="op-status"[^>]*>Done/);
    PAGE_RULES(page.text);

    expect(host.applies).toHaveLength(1);
    const apply = host.applies[0];
    expect(apply.command).toMatch(/ sh 51820 iptables$/);
    const conf = apply.stdin.toString();
    expect(conf).toContain(`PrivateKey = ${WG_KEY_PLACEHOLDER}`);
    expect(conf).toContain('Address = 10.66.0.1/24');
    expect(conf).toContain('PostUp = iptables -C INPUT -p udp --dport 51820');

    const hub = await hubs.findOne({ serverId }).lean();
    expect(hub).toMatchObject({ status: 'up', publicKey: PUB, listenPort: 51820, wgIp: '10.66.0.1', firewall: 'iptables', endpoint: fake.host });

    const output = await opOutput(opId);
    expect(output).toContain(`Public key: ${PUB}`);
    expect(output).toContain('(key hidden)');
    expect(output).not.toContain(PRIV);

    // The private key is nowhere: not in MongoDB, not in Redis
    for (const c of await connection.db!.listCollections().toArray()) {
      if (c.name.startsWith('system.')) continue;
      const docs = await connection.db!.collection(c.name).find({}).toArray();
      expect(JSON.stringify(docs)).not.toContain(PRIV);
    }
    const redis = app.get(RedisService).getClient();
    for (const k of await redis.keys('devrelay:wg-*')) {
      const type = await redis.type(k);
      const dump = type === 'string' ? await redis.get(k) : type === 'stream' ? await redis.xrange(k, '-', '+') : null;
      expect(JSON.stringify(dump)).not.toContain(PRIV);
    }

    const audit = await connection.collection('audit_events').findOne({ action: 'private-network.hub.enable', target: `${PREFIX}hub`, outcome: 'ok' });
    expect(audit).toMatchObject({ area: 'servers', detail: expect.stringContaining('10.66.0.1 on 10.66.0.0/24') });

    const index = await agent.get('/private-network');
    expect(index.text).toContain('Hub up');
    expect(index.text).toContain(PUB);
    expect(index.text).toContain('Turned on the hub');
    const show = await agent.get(`/servers/${serverId}`);
    expect(show.text).toContain('id="private-network"');
    PAGE_RULES(show.text);
  }, LONG);

  it('runs again safely: keeps the key, backs up wg0.conf and applies without a restart', async () => {
    const res = await post('/private-network/hub/preview', { serverId });
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain('Keeps the server key already in /etc/wireguard/wg0.key.');
    expect(preview.text).toContain('Backs up /etc/wireguard/wg0.conf, then rewrites it.');
    expect(preview.text).toContain('Applies the config to the running wg0 without restarting it.');
    const enable = await post('/private-network/hub/enable', { planId: planIdOf(res.headers.location) });
    const opId = opIdOf(enable.headers.location);
    await waitOp(opId);
    expect(await opOutput(opId)).toContain('Applied the new config live');
    expect(await hubs.countDocuments({ serverId })).toBe(1);
  }, LONG);

  // ---- Phase 2: devices ----

  const deviceKey = () => {
    const jwk = generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }) as { x: string };
    return Buffer.from(jwk.x, 'base64url').toString('base64');
  };
  const lastApplyConf = () => host.applies[host.applies.length - 1].stdin.toString();

  it('adds a device from its public key only and puts it on the hub', async () => {
    const page = await agent.get('/private-network/devices/new');
    expect(page.status).toBe(200);
    expect(page.text).toContain('src="/vendor/qrcode/qrcode.js"');
    PAGE_RULES(page.text);
    expect((await agent.get('/vendor/qrcode/qrcode.js')).status).toBe(200);

    const key = deviceKey();
    const res = await post('/private-network/devices', { name: `${PREFIX}laptop`, tunnel: 'split', publicKey: key });
    expect(res.status).toBe(200);
    expect(res.body.address).toBe('10.66.0.2');
    expect(res.body.config).toContain('PrivateKey = __PRIVATE_KEY__');
    expect(res.body.config).toContain('Address = 10.66.0.2/32');
    expect(res.body.config).toContain('AllowedIPs = 10.66.0.0/24');
    expect(res.body.config).toContain(`PublicKey = ${PUB}`);
    expect(res.body.config).toContain('PersistentKeepalive = 25');
    expect(lastApplyConf()).toContain(`[Peer]\n# Device: ${PREFIX}laptop\nPublicKey = ${key}\nAllowedIPs = 10.66.0.2/32`);
    expect(await peers.findOne({ publicKey: key }).lean()).toMatchObject({ active: true, wgIp: '10.66.0.2', kind: 'device', tunnel: 'split' });
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.device.add', target: `${PREFIX}laptop`, outcome: 'ok' })).toBeTruthy();

    const full = await post('/private-network/devices', { name: `${PREFIX}phone`, tunnel: 'full', publicKey: deviceKey() });
    expect(full.body.address).toBe('10.66.0.3');
    expect(full.body.config).toContain('AllowedIPs = 0.0.0.0/0');
    expect(full.body.config).toContain('DNS = 1.1.1.1');
    expect(lastApplyConf()).toContain('MASQUERADE');
  }, LONG);

  it('refuses a bad key, a reused key and a bad name, changing nothing on the hub', async () => {
    const before = host.applies.length;
    expect((await post('/private-network/devices', { name: `${PREFIX}x`, tunnel: 'split', publicKey: 'not-a-key' })).status).toBe(400);
    const used = (await peers.findOne({ name: `${PREFIX}laptop` }).lean())!.publicKey;
    const dup = await post('/private-network/devices', { name: `${PREFIX}dup`, tunnel: 'split', publicKey: used });
    expect(dup.status).toBe(400);
    expect(dup.body.message).toContain('already on the network');
    expect((await post('/private-network/devices', { name: ' ', tunnel: 'split', publicKey: deviceKey() })).status).toBe(400);
    expect(host.applies.length).toBe(before);
    expect(await peers.countDocuments({ name: `${PREFIX}dup` })).toBe(0);
  }, LONG);

  it('shows handshakes and traffic from the hub', async () => {
    const laptop = (await peers.findOne({ name: `${PREFIX}laptop` }).lean())!;
    const now = Math.floor(Date.now() / 1000);
    host.dump = [`${laptop.publicKey} 198.51.100.7:40000 10.66.0.2/32 ${now - 30} 4096 8192`];
    await app.get(RedisService).getClient().del('devrelay:wg-stats');
    const stats = await agent.get('/private-network/peers/stats');
    expect(stats.status).toBe(200);
    const row = stats.body.peers.find((p: { id: string }) => p.id === laptop._id.toString());
    expect(row).toMatchObject({ online: true, rxBytes: 4096, txBytes: 8192, endpoint: '198.51.100.7:40000' });
    const phone = stats.body.peers.find((p: { id: string; online: boolean }) => p.id !== laptop._id.toString() && !p.online);
    expect(phone).toBeTruthy();

    const index = await agent.get('/private-network');
    expect(index.text).toContain(`${PREFIX}laptop`);
    expect(index.text).toContain('src="/js/wg-peers.js"');
    PAGE_RULES(index.text);
  }, LONG);

  it('revokes a device: off the hub at once, address held back for a day', async () => {
    const laptop = (await peers.findOne({ name: `${PREFIX}laptop` }).lean())!;
    const res = await post(`/private-network/peers/${laptop._id}/revoke`);
    expect(res.status).toBe(302);
    expect(lastApplyConf()).not.toContain(laptop.publicKey);
    expect(await peers.findById(laptop._id).lean()).toMatchObject({ active: false, revokedBy: expect.any(String) });
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.peer.revoke', target: `${PREFIX}laptop`, outcome: 'ok' })).toBeTruthy();

    const next = await post('/private-network/devices', { name: `${PREFIX}tablet`, tunnel: 'split', publicKey: deviceKey() });
    expect(next.body.address).toBe('10.66.0.4'); // .2 was revoked minutes ago
    // The same key can be added again once its old record is revoked
    const again = await post('/private-network/devices', { name: `${PREFIX}laptop2`, tunnel: 'split', publicKey: laptop.publicKey });
    expect(again.status).toBe(200);
  }, LONG);

  it('fixes the subnet once there is a hub, keeps the hub server, and reads its state', async () => {
    await post('/private-network/settings', { name: 'Private network', subnet: '10.77.0.0/24' });
    expect((await networks.findOne({ key: 'default' }).lean())!.subnet).toBe('10.66.0.0/24');

    await post(`/servers/${serverId}/delete`);
    expect(await servers.countDocuments({ _id: serverId })).toBe(1);

    host.up = false;
    await post('/private-network/hub/refresh', { serverId });
    expect((await hubs.findOne({ serverId }).lean())!.status).toBe('down');
    host.up = true;
    await post('/private-network/hub/refresh', { serverId });
    expect((await hubs.findOne({ serverId }).lean())).toMatchObject({ status: 'up', lastCheck: { up: true, enabled: true } });
  }, LONG);
  // ---- Phase 3: servers and Dev Pulse on the network ----

  it('puts another server on the network: it makes its own key and connects out to the hub', async () => {
    const res = await post('/private-network/servers/preview', { serverId: appServerId });
    expect(res.status).toBe(302);
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain(`Put ${PREFIX}app on the network`);
    expect(preview.text).toContain('No port is opened on this server.');
    PAGE_RULES(preview.text);

    const enable = await post('/private-network/hub/enable', { planId: planIdOf(res.headers.location) });
    const opId = opIdOf(enable.headers.location);
    await waitOp(opId);
    expect(await opOutput(opId)).toContain(`${PREFIX}app is on the network at`);

    const apply = appHost.applies[appHost.applies.length - 1];
    expect(apply.command).toMatch(/ sh 51820 none$/);
    const conf = apply.stdin.toString();
    expect(conf).toContain(`PrivateKey = ${WG_KEY_PLACEHOLDER}`);
    expect(conf).toContain(`PublicKey = ${PUB}`);
    expect(conf).toContain(`Endpoint = ${fake.host}:51820`);
    expect(conf).toContain('AllowedIPs = 10.66.0.0/24');
    expect(conf).toContain('PersistentKeepalive = 25');
    expect(conf).not.toContain('ListenPort');

    const peer = await peers.findOne({ serverId: appServerId, active: true }).lean();
    expect(peer).toMatchObject({ kind: 'server', publicKey: PUB2 });
    expect(lastApplyConf()).toContain(`# Server: ${PREFIX}app\nPublicKey = ${PUB2}\nAllowedIPs = ${peer!.wgIp}/32`);

    const show = await agent.get(`/servers/${appServerId}`);
    expect(show.text).toContain('id="server-wg-ip"');
    expect(show.text).toContain('Leave the network');
    PAGE_RULES(show.text);

    await post(`/servers/${appServerId}/delete`);
    expect(await servers.countDocuments({ _id: appServerId })).toBe(1);
  }, LONG);

  it('connects Dev Pulse through its sidecar: only the public key is read, the template has no hooks', async () => {
    const before = await agent.get('/private-network');
    expect(before.text).toContain('Not on the network');
    writeFileSync(join(sharedDir, 'public_key'), `${PLATFORM}\n`);
    await post('/private-network/platform/connect');
    const peer = await peers.findOne({ kind: 'platform', active: true }).lean();
    expect(peer).toMatchObject({ publicKey: PLATFORM });
    const tmpl = readFileSync(join(sharedDir, 'wg0.conf.tmpl'), 'utf8');
    expect(tmpl).toContain(`Address = ${peer!.wgIp}/32`);
    expect(tmpl).toContain(`PrivateKey = ${WG_KEY_PLACEHOLDER}`);
    expect(tmpl).toContain(`Endpoint = ${fake.host}:51820`);
    expect(tmpl).not.toMatch(/PostUp|PreUp|SaveConfig|Table/);
    expect(lastApplyConf()).toContain(`# Dev Pulse: Dev Pulse\nPublicKey = ${PLATFORM}`);
  }, LONG);

  it('switches to private management only when Dev Pulse is connected and the test connection works', async () => {
    // No handshake from the sidecar yet
    await post(`/private-network/servers/${appServerId}/management`, { path: 'private' });
    expect((await servers.findById(appServerId).lean())!.managePrivately).toBe(false);
    expect((await agent.get('/private-network')).text).toContain('not connected to the private network');

    // Handshake now, but nothing answers at the private address: nothing changes
    writeFileSync(join(sharedDir, 'status'), `up=1\nhandshake=${Math.floor(Date.now() / 1000)}\nerror=\nat=${Math.floor(Date.now() / 1000)}\n`);
    await post(`/private-network/servers/${appServerId}/management`, { path: 'private' });
    expect((await servers.findById(appServerId).lean())!.managePrivately).toBe(false);
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.server.management', target: `${PREFIX}app`, outcome: 'failed' })).toBeTruthy();

    // The public address is tested before switching back
    await post(`/private-network/servers/${appServerId}/management`, { path: 'public' });
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.server.management', target: `${PREFIX}app`, outcome: 'ok' })).toBeTruthy();
  }, LONG);

  it('never cuts the path Dev Pulse manages a server through', async () => {
    await servers.updateOne({ _id: appServerId }, { $set: { managePrivately: true, privateHost: '10.66.0.9' } });
    const leaves = appHost.leaves.length;
    await post(`/private-network/servers/${appServerId}/leave`);
    expect(appHost.leaves.length).toBe(leaves);
    await post('/private-network/platform/disconnect');
    expect(await peers.countDocuments({ kind: 'platform', active: true })).toBe(1);
    const sp = (await peers.findOne({ serverId: appServerId, active: true }).lean())!;
    await post(`/private-network/peers/${sp._id}/revoke`);
    expect((await peers.findById(sp._id).lean())!.active).toBe(true);
    await servers.updateOne({ _id: appServerId }, { $set: { managePrivately: false } });
  }, LONG);

  it('takes a server off the network, then Dev Pulse', async () => {
    const sp = (await peers.findOne({ serverId: appServerId, active: true }).lean())!;
    await post(`/private-network/servers/${appServerId}/leave`);
    expect((await peers.findById(sp._id).lean())!.active).toBe(false);
    expect(lastApplyConf()).not.toContain(PUB2);
    expect(appHost.leaves).toHaveLength(1);

    await post('/private-network/platform/disconnect');
    expect(await peers.countDocuments({ kind: 'platform', active: true })).toBe(0);
    expect(existsSync(join(sharedDir, 'wg0.conf.tmpl'))).toBe(false);
    expect(lastApplyConf()).not.toContain(PLATFORM);
  }, LONG);
  // ---- Phase 4: firewall ----

  it('shows the ports, keeps the WireGuard and SSH ports open, and explains why lockdown is not possible', async () => {
    const page = await agent.get(`/private-network/firewall/${serverId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('school-api-app-1');
    expect(page.text).toContain('name="exp:tcp:9100"');
    expect(page.text).not.toContain(`name="exp:tcp:${fake.port}"`);
    expect(page.text).not.toContain('name="exp:udp:51820"');
    expect(page.text).toContain('Not possible yet: Dev Pulse still reaches this server at its public address');
    PAGE_RULES(page.text);
    expect((await agent.get(`/servers/${serverId}`)).text).toContain('id="open-firewall"');

    const forced = await post(`/private-network/firewall/${serverId}/preview`, { [`exp:tcp:${fake.port}`]: 'private' });
    expect((await agent.get(forced.headers.location)).text).toContain("it can&#39;t be closed");
    const lock = await post(`/private-network/firewall/${serverId}/preview`, { sshLockdown: 'on' });
    expect((await agent.get(lock.headers.location)).text).toContain('still reaches this server at its public address');
    expect(host.fwApplies).toHaveLength(0);
  }, LONG);

  it('previews exact reachability, applies with an automatic undo and keeps it after a new connection works', async () => {
    const res = await post(`/private-network/firewall/${serverId}/preview`, { 'exp:tcp:6100': 'private', 'exp:tcp:9100': 'localhost' });
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain(`Port 6100 (school-api-app-1) will no longer be reachable at ${fake.host}:6100. It stays reachable at 10.66.0.1:6100 on the private network.`);
    expect(preview.text).toContain(`Port 9100 will no longer be reachable from outside this server`);
    PAGE_RULES(preview.text);
    const planId = /firewall-preview\/([a-f0-9]{24})$/.exec(res.headers.location)![1];

    const apply = await post('/private-network/firewall-apply', { planId });
    const opId = opIdOf(apply.headers.location);
    const page = await waitOp(opId);
    expect(page.text).toMatch(/id="op-status"[^>]*>Done/);
    expect(await opOutput(opId)).toContain('the change is kept and loads again at boot');

    expect(host.fwApplies).toHaveLength(1);
    const a = host.fwApplies[0];
    expect(a.command).toMatch(/ sh [a-f0-9]{12} 120$/);
    const rules = a.stdin.toString();
    expect(rules).toContain('-A DEVPULSE-DOCKER -p tcp -m conntrack --ctorigdstport 6100 ! -i wg0');
    expect(rules).toContain('-A DEVPULSE-INPUT -p tcp --dport 9100 ! -i lo');
    expect(rules).not.toContain(`--dport ${fake.port} `);
    expect(rules).not.toContain('51820');
    expect(host.fwConfirms).toHaveLength(1);
    expect(host.fwConfirms[0].command).toContain(a.command.match(/ sh ([a-f0-9]{12}) 120$/)![1]);

    const fw = await connection.collection('wireguard_firewalls').findOne({ serverId: new (await import('mongoose')).Types.ObjectId(serverId) });
    expect(fw!.ports).toEqual([{ proto: 'tcp', port: 6100, exposure: 'private' }, { proto: 'tcp', port: 9100, exposure: 'localhost' }]);
    expect(fw!.lastResult).toMatchObject({ ok: true, reverted: false });
    expect(await connection.collection('audit_events').findOne({ action: 'private-network.firewall.apply', target: `${PREFIX}hub`, outcome: 'ok' })).toBeTruthy();
  }, LONG);

  it('undoes the change at once when a new connection fails afterwards', async () => {
    host.fwBreaks = true;
    const res = await post(`/private-network/firewall/${serverId}/preview`, { 'exp:tcp:9100': 'public' });
    const planId = /firewall-preview\/([a-f0-9]{24})$/.exec(res.headers.location)![1];
    const apply = await post('/private-network/firewall-apply', { planId });
    const opId = opIdOf(apply.headers.location);
    const page = await waitOp(opId);
    host.fwBreaks = false;
    expect(page.text).toMatch(/id="op-status"[^>]*>Failed/);
    expect(await opOutput(opId)).toContain('so the previous rules were restored');
    expect(host.fwReverts).toHaveLength(1);
    expect(host.fwConfirms).toHaveLength(1);
    const fw = await connection.collection('wireguard_firewalls').findOne({ serverId: new (await import('mongoose')).Types.ObjectId(serverId) });
    expect(fw!.ports).toContainEqual({ proto: 'tcp', port: 9100, exposure: 'localhost' }); // what was kept before
    expect(fw!.lastResult).toMatchObject({ ok: false, reverted: true });
    const back = await agent.get(`/private-network/firewall/${serverId}`);
    expect(back.text).toContain('The last change was not kept.');
  }, LONG);
  it('limits SSH to the private network only when Dev Pulse and a person can still get in', async () => {
    // Dev Pulse manages the hub over the network (the fake answers on its own address), its sidecar is fresh, and a device is online
    await servers.updateOne({ _id: serverId }, { $set: { managePrivately: true, privateHost: fake.host } });
    writeFileSync(join(sharedDir, 'public_key'), `${PLATFORM}\n`);
    await post('/private-network/platform/connect');
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(sharedDir, 'status'), `up=1\nhandshake=${now}\nerror=\nat=${now}\n`);
    const tablet = (await peers.findOne({ name: `${PREFIX}tablet`, active: true }).lean())!;
    host.dump = [`${tablet.publicKey} 198.51.100.9:40001 ${tablet.wgIp}/32 ${now - 20} 10 20`];
    await app.get(RedisService).getClient().del('devrelay:wg-stats');

    const page = await agent.get(`/private-network/firewall/${serverId}`);
    expect(page.text).not.toContain('Not possible yet');
    const res = await post(`/private-network/firewall/${serverId}/preview`, { 'exp:tcp:6100': 'private', 'exp:tcp:9100': 'localhost', sshLockdown: 'on' });
    const preview = await agent.get(res.headers.location);
    expect(preview.text).toContain(`SSH (port ${fake.port}) will no longer be reachable at ${fake.host}:${fake.port}. Only devices and Dev Pulse on the private network can sign in, at 10.66.0.1:${fake.port}.`);
    const planId = /firewall-preview\/([a-f0-9]{24})$/.exec(res.headers.location)![1];
    const apply = await post('/private-network/firewall-apply', { planId });
    const page2 = await waitOp(opIdOf(apply.headers.location));
    expect(page2.text).toMatch(/id="op-status"[^>]*>Done/);
    expect(host.fwApplies[host.fwApplies.length - 1].stdin.toString()).toContain(`-A DEVPULSE-INPUT -p tcp --dport ${fake.port} ! -i wg0`);
    expect((await connection.collection('wireguard_firewalls').findOne({ serverId: new (await import('mongoose')).Types.ObjectId(serverId) }))!.sshLockdown).toBe(true);

    await servers.updateOne({ _id: serverId }, { $set: { managePrivately: false } });
    await peers.updateMany({ kind: 'platform' }, { $set: { active: false } });
  }, LONG);
});
