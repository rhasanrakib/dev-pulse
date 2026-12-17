import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { createTestApp, loginAdmin, type Agent } from './support/test-app';
import { startFakeSshServer, type FakeSshServer } from './support/fake-ssh-server';
import { SshKey, SshKeyDocument } from '../src/modules/ssh/schemas/ssh-key.schema';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';
import { SshKeysService } from '../src/modules/ssh/ssh-keys.service';
import { decryptSecret } from '../src/common/methods/crypto.util';
import { AppConfigService } from '../src/modules/config/app-config.service';
import { utils } from 'ssh2';

/**
 * Servers and SSH keys: generating keys, adding a Server, reading and pinning
 * its host key, checking its tools over SSH, and refusing a changed host key.
 */
const PREFIX = 'e2e-srv-';
const LONG = 30000;

describe('Servers and SSH keys (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let keys: Model<SshKeyDocument>;
  let servers: Model<ServerDocument>;
  let fake: FakeSshServer;
  let keyId: string;
  let serverId: string;

  const cleanup = async () => {
    await servers.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await keys.deleteMany({ name: { $regex: `^${PREFIX}` } });
  };

  beforeAll(async () => {
    app = await createTestApp();
    ({ agent, csrf } = await loginAdmin(app));
    keys = app.get(getModelToken(SshKey.name));
    servers = app.get(getModelToken(Server.name));
    await cleanup();
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await fake?.close();
  }, LONG);

  it('generates an SSH key: public key shown, private key encrypted', async () => {
    const res = await agent.post('/admin/ssh-keys').type('form').send({ _csrf: csrf, mode: 'generate', name: `${PREFIX}main` });
    expect(res.status).toBe(302);
    const key = await keys.findOne({ name: `${PREFIX}main` }).lean();
    expect(key).toBeTruthy();
    keyId = key!._id.toString();
    expect(key!.publicKey).toMatch(/^ssh-ed25519 AAAA\S+ devpulse:e2e-srv-main$/);
    expect(key!.privateKeyEncrypted).not.toContain('PRIVATE KEY');
    const plain = decryptSecret(key!.privateKeyEncrypted, app.get(AppConfigService).encryptionKey);
    expect(plain).toContain('BEGIN OPENSSH PRIVATE KEY');

    const page = await agent.get(`/admin/ssh-keys/${keyId}`);
    expect(page.text).toContain(key!.publicKey);
    expect(page.text).not.toContain('PRIVATE KEY');
  });

  it('rejects an import that is not a private key', async () => {
    const res = await agent
      .post('/admin/ssh-keys')
      .type('form')
      .send({ _csrf: csrf, mode: 'import', name: `${PREFIX}bad`, privateKey: 'ssh-ed25519 AAAA public' });
    expect(res.status).toBe(302);
    expect(await keys.countDocuments({ name: `${PREFIX}bad` })).toBe(0);
  });

  it('adds a Server, reads its host key, and pins it only on confirmation', async () => {
    const key = await keys.findById(keyId).lean();
    fake = await startFakeSshServer({
      authorizedKeys: [await app.get(SshKeysService).privateKey(keyId)],
      handler: ({ command }) => {
        if (command.includes('uname')) return { stdout: 'Linux x86_64\nUbuntu 24.04 LTS\n' };
        if (command.includes('docker version')) return { stdout: '27.3.1\n' };
        if (command.includes('docker compose version')) return { stdout: '2.29.7\n' };
        if (command.includes('git --version')) return { stdout: 'git version 2.43.0\n' };
        if (command.includes('nginx -v')) return { stderr: 'sh: nginx: command not found\n', code: 127 };
        if (command.includes('certbot')) return { stdout: 'certbot 2.9.0\n' };
        return undefined;
      },
    });

    const res = await agent.post('/admin/servers').type('form').send({
      _csrf: csrf,
      name: `${PREFIX}app-1`,
      host: fake.host,
      port: String(fake.port),
      username: 'deploy',
      sshKeyId: keyId,
      useSudo: 'on',
      roles: ['build', 'run'],
      deployRoot: '/opt/devpulse',
    });
    expect(res.status).toBe(302);
    const server = await servers.findOne({ name: `${PREFIX}app-1` }).lean();
    serverId = server!._id.toString();
    expect(server!.hostKey).toBeNull();

    const page = await agent.get(`/admin/servers/${serverId}`);
    expect(page.text).toContain('Not connected');
    expect(page.text).toContain(key!.publicKey);

    await agent.post(`/admin/servers/${serverId}/host-key`).type('form').send({ _csrf: csrf });
    const pending = await servers.findById(serverId).lean();
    expect(pending!.pendingHostKey).toEqual({ algorithm: 'ssh-ed25519', fingerprint: fake.fingerprint });
    expect(pending!.hostKey).toBeNull();
    expect((await agent.get(`/admin/servers/${serverId}`)).text).toContain(fake.fingerprint);

    // A fingerprint other than the one shown is refused
    await agent.post(`/admin/servers/${serverId}/host-key/confirm`).type('form').send({ _csrf: csrf, fingerprint: 'SHA256:other' });
    expect((await servers.findById(serverId).lean())!.hostKey).toBeNull();

    await agent.post(`/admin/servers/${serverId}/host-key/confirm`).type('form').send({ _csrf: csrf, fingerprint: fake.fingerprint });
    const pinned = await servers.findById(serverId).lean();
    expect(pinned!.hostKey!.fingerprint).toBe(fake.fingerprint);
    expect(pinned!.pendingHostKey).toBeNull();
  }, LONG);

  it('checks tools through sudo; a missing nginx is optional', async () => {
    fake.reset();
    await agent.post(`/admin/servers/${serverId}/check`).type('form').send({ _csrf: csrf });
    const server = await servers.findById(serverId).lean();
    expect(server!.lastCheck!.error).toBeNull();
    expect(server!.lastCheck!.ok).toBe(true);
    expect(server!.lastCheck!.os).toBe('Ubuntu 24.04 LTS · Linux x86_64');
    const nginx = server!.lastCheck!.items.find((i) => i.key === 'nginx')!;
    expect(nginx).toMatchObject({ ok: false, optional: true });
    expect(fake.find('sudo -n true')).toHaveLength(1);
    expect(fake.find("sudo -n docker version --format '{{.Server.Version}}'")).toHaveLength(1);
    expect(fake.find('sudo -n docker compose version --short')).toHaveLength(1);
    expect(server!.lastCheck!.items.find((i) => i.key === 'deployRoot')).toMatchObject({ ok: true, optional: false, detail: 'Writable: /opt/devpulse' });
    expect(fake.find(`sudo -n sh -c 'mkdir -p -- "$1" && test -w "$1"' sh /opt/devpulse`)).toHaveLength(1);

    const page = await agent.get(`/admin/servers/${serverId}`);
    expect(page.text).toMatch(/id="server-status">Ready</);
    expect(page.text).toContain('27.3.1');
  }, LONG);

  it('lists containers from docker ps', async () => {
    fake.setHandler(({ command }) =>
      command.includes('docker ps')
        ? { stdout: JSON.stringify({ Names: 'devpulse-school-api-app-1', State: 'running', Status: 'Up 2 hours', Image: 'devpulse/school-api:abc', Ports: '127.0.0.1:3001->3000/tcp' }) + '\n' }
        : undefined,
    );
    const page = await agent.get(`/admin/servers/${serverId}/containers`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('devpulse-school-api-app-1');
    expect(page.text).toContain('Running');
  }, LONG);

  it('refuses to connect when the host key changes', async () => {
    await servers.updateOne({ _id: serverId }, { $set: { 'hostKey.fingerprint': 'SHA256:somethingElse' } });
    await agent.post(`/admin/servers/${serverId}/check`).type('form').send({ _csrf: csrf });
    const server = await servers.findById(serverId).lean();
    expect(server!.lastCheck!.error).toMatch(/Host key of 127\.0\.0\.1 changed/);
    expect((await agent.get(`/admin/servers/${serverId}`)).text).toMatch(/id="server-status">Unreachable</);
    await servers.updateOne({ _id: serverId }, { $set: { 'hostKey.fingerprint': fake.fingerprint } });
  }, LONG);

  it('reports a key the server does not accept', async () => {
    await agent.post('/admin/ssh-keys').type('form').send({ _csrf: csrf, mode: 'generate', name: `${PREFIX}other` });
    const other = await keys.findOne({ name: `${PREFIX}other` }).lean();
    await servers.updateOne({ _id: serverId }, { $set: { sshKeyId: other!._id } });
    await agent.post(`/admin/servers/${serverId}/check`).type('form').send({ _csrf: csrf });
    expect((await servers.findById(serverId).lean())!.lastCheck!.error).toMatch(/rejected the SSH key/);
    await servers.updateOne({ _id: serverId }, { $set: { sshKeyId: keyId } });
  }, LONG);

  it('changing the host unpins the host key', async () => {
    await agent.post(`/admin/servers/${serverId}`).type('form').send({
      _csrf: csrf, name: `${PREFIX}app-1`, host: '127.0.0.2', port: String(fake.port), username: 'deploy',
      sshKeyId: keyId, useSudo: 'on', roles: ['run'], deployRoot: '/srv/apps',
    });
    const server = await servers.findById(serverId).lean();
    expect(server!.hostKey).toBeNull();
    expect(server!.roles).toEqual(['run']);
    expect(server!.deployRoot).toBe('/srv/apps');
  });

  it('validates Server input', async () => {
    for (const bad of [
      { host: 'bad host;rm', username: 'deploy' },
      { host: '10.0.0.1', username: '-oProxyCommand=x' },
      { host: '10.0.0.1', username: 'deploy', deployRoot: 'relative/dir' },
      { host: '10.0.0.1', username: 'deploy', roles: [] },
    ]) {
      await agent.post('/admin/servers').type('form').send({
        _csrf: csrf, name: `${PREFIX}bad`, port: '22', sshKeyId: keyId, roles: ['run'], deployRoot: '/opt/devpulse', ...bad,
      });
      expect(await servers.countDocuments({ name: `${PREFIX}bad` })).toBe(0);
    }
  });

  it('keeps a key that a Server uses', async () => {
    await agent.post(`/admin/ssh-keys/${keyId}/delete`).type('form').send({ _csrf: csrf });
    expect(await keys.countDocuments({ _id: keyId })).toBe(1);
  });

  it('adds a Server with a private key you already have, pasted into the form', async () => {
    // The admin's own key, already in the server's authorized_keys
    const own = utils.generateKeyPairSync('ed25519');
    const pastedFake = await startFakeSshServer({ authorizedKeys: [own.private] });
    try {
      const form = await agent.get('/admin/servers/new');
      expect(form.text).toContain('Paste an existing private key');
      expect(form.text).toContain('id="privateKey"');

      const bad = await agent.post('/admin/servers').type('form').send({
        _csrf: csrf, name: `${PREFIX}pasted`, host: pastedFake.host, port: pastedFake.port, username: 'deploy', sshKeyId: 'import',
        privateKey: 'ssh-ed25519 AAAAC3Nza public-half-only', roles: ['run'],
      });
      expect(bad.headers.location).toBe('/admin/servers/new');
      expect(await servers.countDocuments({ name: `${PREFIX}pasted` })).toBe(0);
      const again = await agent.get('/admin/servers/new');
      expect(again.text).toContain('Paste the key again');
      expect(again.text).toMatch(/<option value="import" selected>/);

      const send = (name: string) => agent.post('/admin/servers').type('form').send({
        _csrf: csrf, name, host: pastedFake.host, port: pastedFake.port, username: 'deploy', sshKeyId: 'import',
        privateKey: own.private.replace(/\n/g, '\r\n'), roles: ['run'],
      });
      const res = await send(`${PREFIX}pasted`);
      expect(res.status).toBe(302);
      const server = (await servers.findOne({ name: `${PREFIX}pasted` }).lean())!;
      const key = (await keys.findById(server.sshKeyId).lean())!;
      expect(key).toMatchObject({ name: `${PREFIX}pasted key`, origin: 'imported' });
      expect(key.privateKeyEncrypted).not.toContain('PRIVATE KEY');

      const page = await agent.get(res.headers.location);
      expect(page.text).toContain('This is a key you pasted');
      expect(page.text).not.toContain('PRIVATE KEY');

      // It really signs in with the pasted key
      await agent.post(`/admin/servers/${server._id}/host-key`).type('form').send({ _csrf: csrf });
      const pending = (await servers.findById(server._id).lean())!.pendingHostKey!;
      await agent.post(`/admin/servers/${server._id}/host-key/confirm`).type('form').send({ _csrf: csrf, fingerprint: pending.fingerprint });
      expect((await servers.findById(server._id).lean())!.lastCheck).toMatchObject({ error: null });

      // Pasting the same key for another Server keeps one copy
      const count = await keys.countDocuments();
      await send(`${PREFIX}pasted-2`);
      const second = (await servers.findOne({ name: `${PREFIX}pasted-2` }).lean())!;
      expect(second.sshKeyId.toString()).toBe(server.sshKeyId.toString());
      expect(await keys.countDocuments()).toBe(count);
    } finally {
      await servers.deleteMany({ name: { $in: [`${PREFIX}pasted`, `${PREFIX}pasted-2`] } });
      await pastedFake.close();
    }
  }, LONG);

  it('deletes an unused key from the list; a key in use says what uses it', async () => {
    await agent.post('/admin/ssh-keys').type('form').send({ _csrf: csrf, mode: 'generate', name: `${PREFIX}spare` });
    const spare = (await keys.findOne({ name: `${PREFIX}spare` }).lean())!;
    const list = await agent.get('/admin/ssh-keys');
    expect(list.text).toContain(`data-dialog-open="#delete-key-${spare._id}"`);
    expect(list.text).toContain(`action="/admin/ssh-keys/${spare._id}/delete"`);
    expect(list.text).toContain(`href="/admin/ssh-keys/${keyId}#key-usage"`); // used by a Server
    expect((await agent.get(`/admin/ssh-keys/${keyId}`)).text).toContain('id="delete-key-blocked"');

    const del = await agent.post(`/admin/ssh-keys/${spare._id}/delete`).type('form').send({ _csrf: csrf });
    expect(del.headers.location).toBe('/admin/ssh-keys');
    expect(await keys.countDocuments({ _id: spare._id })).toBe(0);
  });

  it('pages have no inline scripts, handlers or styles and need a login', async () => {
    for (const url of ['/admin/servers', '/admin/servers/new', `/admin/servers/${serverId}`, `/admin/servers/${serverId}/edit`, '/admin/ssh-keys', `/admin/ssh-keys/${keyId}`]) {
      const res = await agent.get(url);
      expect(res.status).toBe(200);
      expect(res.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(res.text).not.toMatch(/\son[a-z]+=/i);
      expect(res.text).not.toMatch(/\sstyle=/i);
    }
    const anon = await (await import('supertest')).default(app.getHttpServer()).get('/admin/servers');
    expect(anon.status).toBe(302);
    const noCsrf = await agent.post(`/admin/servers/${serverId}/check`).type('form').send({});
    expect(noCsrf.status).toBe(403);
  });

  it('deletes a Server that no Service uses', async () => {
    const res = await agent.post(`/admin/servers/${serverId}/delete`).type('form').send({ _csrf: csrf });
    expect(await servers.countDocuments({ _id: serverId })).toBe(0);
    // Its key is now unused: the message says so, and the list offers Delete
    const list = await agent.get(res.headers.location);
    expect(list.text).toContain('is no longer used; you can delete it');
    expect((await agent.get('/admin/ssh-keys')).text).toContain(`data-dialog-open="#delete-key-${keyId}"`);
  });
});
