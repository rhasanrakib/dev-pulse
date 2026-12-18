import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { ProjectAppsService } from '../src/modules/projects/project-apps.service';
import { createTestApp, E2E_OWNER, loginAdmin, loginAs, waitFor, type Agent } from './support/test-app';
import { AdminRateLimiterService } from '../src/modules/admin-auth/services/admin-rate-limiter.service';
import { AdminUser, type AdminUserDocument } from '../src/modules/admin-auth/schemas/admin-user.schema';
import { ROLE_PRESETS } from '../src/common/constants/access.constants';
import { startFakeSshServer, type FakeReply, type FakeSshServer, type RecordedExec } from './support/fake-ssh-server';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { SshKeysService } from '../src/modules/ssh/ssh-keys.service';
import { Server, ServerDocument } from '../src/modules/servers/schemas/server.schema';
import { Deployment, DeploymentDocument } from '../src/modules/deployments/schemas/deployment.schema';
import { NotificationType } from '../src/modules/notification-types/schemas/notification-type.schema';
import { DeploymentsService } from '../src/modules/deployments/deployments.service';
import { Project, type ProjectDocument } from '../src/modules/projects/schemas/project.schema';

/**
 * The deployment pipeline end to end, against fake SSH servers that record
 * every command: clone, build, image copy, compose, health checks, the global
 * one-at-a-time queue, cancel, rollback, stop and secret masking.
 */
const PREFIX = 'e2e-dep-';
const SLUG = 'e2e-deploy';
const LONG = 60000;
const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const SECRET = 'supersecret-db-password';
const IMAGE_BYTES = Buffer.from('fake-image-layer-'.repeat(4096));

/** A scripted Docker host: tracks which images it has. */
function dockerHost() {
  const images = new Set<string>();
  const state = {
    images,
    sha: SHA1,
    buildFails: false,
    buildDelayMs: 0,
    psReply: '{"Service":"app","State":"running","Health":""}\n',
    /** The repo's compose file, for Services that read it from the repo. */
    compose: '',
    buildFile: '',
    handler: (e: RecordedExec): FakeReply | undefined => {
      const c = e.command;
      if (c.startsWith('mktemp')) return { stdout: '/tmp/devpulse-build-Ab12Cd34\n' };
      if (c.includes('DEVPULSE_COMPOSE')) return { stdout: `DEVPULSE_COMPOSE docker-compose.yml\n${state.compose}` };
      if (c.includes('cat > "$1"') && c.includes('.devpulse-compose.build.yaml')) {
        state.buildFile = e.stdin.toString();
        return undefined;
      }
      if (/docker compose .* build [A-Za-z0-9._-]+$/.test(c)) {
        const tag = /image: (\S+)/.exec(state.buildFile)![1];
        images.add(tag);
        return { stdout: `#7 naming to ${tag} done\n` };
      }
      if (c.includes('git clone')) {
        return { stdout: `Cloning…\nDEVPULSE_COMMIT ${state.sha}\nDEVPULSE_AUTHOR Ana\nDEVPULSE_SUBJECT fix login\n` };
      }
      if (c.includes('docker build')) {
        if (state.buildFails) return { stdout: '#5 ERROR: failed to solve\n', code: 1, delayMs: state.buildDelayMs };
        const tag = /-t (\S+)/.exec(c)![1];
        images.add(tag);
        return { stdout: `#1 building with ${SECRET} in a build arg\n#9 naming to ${tag} done\n`, delayMs: state.buildDelayMs };
      }
      if (c.includes('docker image inspect')) {
        const tag = c.split(' ').pop()!;
        return images.has(tag) ? { stdout: 'sha256:1\n' } : { stderr: 'Error: No such image\n', code: 1 };
      }
      if (c.includes('docker save')) return { stdout: IMAGE_BYTES };
      if (c.includes('docker load')) {
        const tag = [...lastSaved][0];
        if (tag && e.stdin.length === IMAGE_BYTES.length) images.add(tag);
        return { stdout: `Loaded image: ${tag}\n` };
      }
      if (c.includes(' ps --all')) return { stdout: state.psReply };
      if (c.includes('docker image ls')) return { stdout: [...images].reverse().join('\n') + '\n' };
      return undefined;
    },
  };
  return state;
}
// The tag being copied, shared between the fake source and target hosts
const lastSaved = new Set<string>();

describe('Deployments (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let users: Model<AdminUserDocument>;
  let csrf: string;
  let servers: Model<ServerDocument>;
  let projects: Model<ProjectDocument>;
  let deployments: Model<DeploymentDocument>;
  let build: FakeSshServer;
  let runA: FakeSshServer;
  let runB: FakeSshServer;
  const hosts = { build: dockerHost(), runA: dockerHost(), runB: dockerHost() };
  let keyId: string;
  let projectId: string;
  let buildServerId: string;
  let runIds: string[] = [];

  const cleanup = async () => {
    const mine = await projects.find({ slug: { $regex: `^${SLUG}` } }).lean();
    await deployments.deleteMany({ projectId: { $in: mine.map((p) => p._id) } });
    // A Project with an app can't be deleted: remove the app first
    await projects.updateMany({ _id: { $in: mine.map((p) => p._id) } }, { $set: { app: null } });
    for (const p of mine) await app.get(ProjectsService).delete(p._id.toString());
    await servers.deleteMany({ name: { $regex: `^${PREFIX}` } });
    await app.get(getModelToken('SshKey')).deleteMany({ name: { $regex: `^${PREFIX}` } });
  };
  /** A Project's app as stored. */
  const appOf = async (id: string) => (await projects.findById(id).lean())!.app!;
  /** Creates a Project (no app yet). */
  const newProject = async (name: string, slug: string) =>
    (await app.get(ProjectsService).create({ name: `${PREFIX}${name}`, slug })).project._id.toString();
  /** Sets up deployment for a Project from the admin form. */
  const setUpApp = (id: string, body: Record<string, unknown>) => agent.post(`/projects/${id}/app`).type('form').send({
    _csrf: csrf, repoUrl: 'git@github.com:jatri/school.git', branch: 'main', sshKeyId: keyId, buildServerId, context: '.', ...body,
  });

  const deploymentOf = (id: string) => deployments.findById(id).lean();
  const finished = (id: string) => waitFor(async () => {
    const d = await deploymentOf(id);
    return d && ['succeeded', 'failed', 'cancelled'].includes(d.status) ? d : null;
  }, { timeoutMs: 30000, intervalMs: 100 }).then((d) => d!);
  const deploy = async (pid = projectId, action = 'deploy', body: Record<string, string> = {}) => {
    const res = await agent.post(`/projects/${pid}/app/${action}`).type('form').send({ _csrf: csrf, ...body });
    expect(res.status).toBe(302);
    const m = /\/deployments\/([a-f0-9]{24})/.exec(res.headers.location);
    if (!m) throw new Error(`No deployment queued: ${res.headers.location}`);
    return m[1];
  };

  beforeAll(async () => {
    app = await createTestApp();
    ({ agent, csrf } = await loginAdmin(app));
    users = app.get(getModelToken(AdminUser.name));
    servers = app.get(getModelToken(Server.name));
    projects = app.get(getModelToken(Project.name));
    deployments = app.get(getModelToken(Deployment.name));
    await cleanup();

    const key = await app.get(SshKeysService).generate(`${PREFIX}key`);
    keyId = key._id.toString();
    const privateKey = await app.get(SshKeysService).privateKey(keyId);
    const wrap = (h: ReturnType<typeof dockerHost>) => (e: RecordedExec) => {
      if (e.command.includes('docker save')) lastSaved.clear(), lastSaved.add(e.command.match(/docker save (\S+)/)![1]);
      return h.handler(e);
    };
    build = await startFakeSshServer({ authorizedKeys: [privateKey], handler: wrap(hosts.build) });
    runA = await startFakeSshServer({ authorizedKeys: [privateKey], handler: wrap(hosts.runA) });
    runB = await startFakeSshServer({ authorizedKeys: [privateKey], handler: wrap(hosts.runB) });
    const mk = async (name: string, f: FakeSshServer, roles: ('build' | 'run')[], useSudo: boolean) =>
      (await servers.create({ name: `${PREFIX}${name}`, host: f.host, port: f.port, username: 'deploy', sshKeyId: key._id, useSudo, roles, hostKey: { algorithm: 'ssh-ed25519', fingerprint: f.fingerprint } }))._id.toString();
    buildServerId = await mk('build', build, ['build'], false);
    runIds = [await mk('run-a', runA, ['run'], true), await mk('run-b', runB, ['run'], false)];

    projectId = await newProject('School', SLUG);
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await Promise.all([build?.close(), runA?.close(), runB?.close()]);
  }, LONG);

  it('sets up deployment for a Project from the admin form with a starting compose file', async () => {
    const res = await setUpApp(projectId, {
      dockerfile: 'apps/api/Dockerfile', runServerIds: runIds, appPort: '3001', containerPort: '3000', domains: 'api.school.test',
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/projects/${projectId}?tab=repos`);
    const svc = await appOf(projectId);
    expect(svc).toMatchObject({ namespace: SLUG, slug: 'app' });
    expect(svc!.compose).toContain('image: ${DEVPULSE_IMAGE}');
    expect(svc!.compose).toContain('"127.0.0.1:3001:3000"');
    expect(svc!.runServerIds.map(String)).toEqual(runIds);

    // Env file: runtime and written into the build
    await agent.post(`/projects/${projectId}/app/env-files`).type('form').send({
      _csrf: csrf, name: '.env', content: `DB_PASSWORD=${SECRET}\nNEXT_PUBLIC_API=https://api.school.test\n`, runtime: 'on', buildPath: 'apps/web/.env.production',
    });
    const withEnv = await appOf(projectId);
    expect(withEnv!.envFiles[0].keys).toEqual(['DB_PASSWORD', 'NEXT_PUBLIC_API']);
    expect(withEnv!.envFiles[0].contentEncrypted).not.toContain(SECRET);
    const page = await agent.get(`/projects/${projectId}?tab=env`);
    expect(page.text).toContain('DB_PASSWORD');
    expect(page.text).not.toContain(SECRET);
  });

  it('refuses a second app on a Project, and unsafe input', async () => {
    const again = await setUpApp(projectId, { dockerfile: 'Dockerfile', runServerIds: runIds });
    expect(again.headers.location).toBe(`/projects/${projectId}/app/new`);
    expect((await appOf(projectId)).build.dockerfile).toBe('apps/api/Dockerfile');

    const badId = await newProject('Bad', `${SLUG}-bad`);
    for (const bad of [
      { repoUrl: 'https://github.com/x/y.git' },
      { branch: '--upload-pack=touch' },
      { dockerfile: '../../etc/passwd' },
      { runServerIds: [buildServerId] },
      { domains: 'a.com;return 301' },
      { composeSource: 'repo', composePath: '../other/compose.yml' },
      { composeSource: 'repo', composeService: 'api;rm' },
    ]) {
      await setUpApp(badId, { repoUrl: 'git@github.com:a/b.git', dockerfile: 'Dockerfile', runServerIds: runIds, ...bad });
      expect((await projects.findById(badId).lean())!.app).toBeNull();
    }
    const compose = await agent.post(`/projects/${projectId}/app/compose`).type('form').send({ _csrf: csrf, compose: 'services:\n  app:\n    build: .\n' });
    expect(compose.status).toBe(302);
    expect((await appOf(projectId)).compose).toContain('${DEVPULSE_IMAGE}');
  });

  it("shows an env file's values only after the password, every time", async () => {
    const svc = await appOf(projectId);
    const fileId = String(svc!.envFiles[0]._id);
    const url = `/projects/${projectId}/app/env-files/${fileId}/reveal`;
    const page = await agent.get(`/projects/${projectId}?tab=env`);
    expect(page.text).toContain(`data-dialog-open="#reveal-env-${fileId}"`);
    expect(page.text).toContain('/js/env-reveal.js');
    await app.get(AdminRateLimiterService).clear('env-reveal', String((await users.findOne({ email: E2E_OWNER.email }).lean())!._id));

    const noPassword = await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf });
    expect(noPassword.status).toBe(400);
    const wrong = await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf, password: 'not my password' });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual({ message: 'Wrong password' });
    expect(JSON.stringify(wrong.body)).not.toContain(SECRET);

    const ok = await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf, password: E2E_OWNER.password });
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body.content).toBe(`DB_PASSWORD=${SECRET}\nNEXT_PUBLIC_API=https://api.school.test\n`);
    // The next look needs the password again
    expect((await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf })).status).toBe(400);
    // And the CSRF token
    expect((await agent.post(url).type('form').set('Accept', 'application/json').send({ password: E2E_OWNER.password })).status).toBe(403);

    // Deploy: View can't
    const viewer = await loginAs(app, 'e2e-deploy-viewer@example.test', 'viewer', ROLE_PRESETS.viewer, 'e2e viewer correct horse');
    const denied = await viewer.agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: viewer.csrf, password: 'e2e viewer correct horse' });
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain(SECRET);
    await users.deleteOne({ email: 'e2e-deploy-viewer@example.test' });

    // Wrong passwords are limited
    for (let i = 0; i < 5; i++) await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf, password: `wrong ${i}` });
    const limited = await agent.post(url).type('form').set('Accept', 'application/json').send({ _csrf: csrf, password: E2E_OWNER.password });
    expect(limited.status).toBe(429);
    await app.get(AdminRateLimiterService).clear('env-reveal', String((await users.findOne({ email: E2E_OWNER.email }).lean())!._id));
  });

  it('deploys: clone, build, copy to both run servers, compose up, health check', async () => {
    [build, runA, runB].forEach((f) => f.reset());
    const id = await deploy();
    const d = await finished(id);
    expect(d.error).toBeNull();
    expect(d.status).toBe('succeeded');
    expect(d.commit).toEqual({ sha: SHA1, author: 'Ana', message: 'fix login' });
    expect(d.imageTag).toBe(`devpulse/${SLUG}-app:${SHA1.slice(0, 7)}-${id.slice(-6)}`);
    expect(d.steps.map((s) => `${s.key}:${s.status}`)).toEqual(['clone:succeeded', 'build:succeeded', 'transfer:succeeded', 'deploy:succeeded', 'cleanup:succeeded']);
    expect(d.targets.map((t) => t.status)).toEqual(['succeeded', 'succeeded']);

    // Build server: the key and env file travel on stdin, never in a command
    const clone = build.find('git clone')[0];
    expect(clone.stdin.toString()).toContain('OPENSSH PRIVATE KEY');
    expect(clone.command).toContain('git@github.com:jatri/school.git');
    const envWrite = build.find('/tmp/devpulse-build-Ab12Cd34/src/apps/web/.env.production')[0];
    expect(envWrite.stdin.toString()).toContain(SECRET);
    const dockerBuild = build.find('docker build')[0];
    expect(dockerBuild.pty).toBe(true);
    expect(dockerBuild.command).toContain('-f /tmp/devpulse-build-Ab12Cd34/src/apps/api/Dockerfile');
    expect(build.execs[build.execs.length - 1].command).toBe('rm -rf -- /tmp/devpulse-build-Ab12Cd34');
    for (const f of [build, runA, runB]) {
      for (const e of f.execs) {
        expect(e.command).not.toContain(SECRET);
        expect(e.command).not.toContain('PRIVATE KEY');
      }
    }

    // Run servers: image bytes arrive intact; compose and .env written; sudo only on run-a
    for (const [f, prefix] of [[runA, 'sudo -n '], [runB, '']] as const) {
      expect(f.find('docker load')[0].stdin.length).toBe(IMAGE_BYTES.length);
      expect(f.find(`/opt/devpulse/${SLUG}/app/compose.yaml`)[0].stdin.toString()).toContain('${DEVPULSE_IMAGE}');
      expect(f.find(`/opt/devpulse/${SLUG}/app/.env`)[0].stdin.toString()).toContain(SECRET);
      const up = f.find('up --detach')[0];
      expect(up.command.startsWith(`${prefix}env DEVPULSE_IMAGE=${d.imageTag} docker compose`)).toBe(true);
      expect(up.command).toContain(`-p devpulse-${SLUG}-app`);
    }

    // The log is masked and the Project's app points at the new image
    expect(d.log).toContain('naming to');
    expect(d.log).toContain('••••');
    expect(d.log).not.toContain(SECRET);
    const svc = await appOf(projectId);
    expect(svc!.currentImageTag).toBe(d.imageTag);
    expect(svc!.currentDeploymentId!.toString()).toBe(id);

    // deploy.succeeded was auto-registered on the Project (Routes off). It is
    // sent just after the deployment is marked finished, so wait for it.
    expect(await typeRegistered('deploy.succeeded')).toBe(true);
  }, LONG);

  /** NotificationType.projectId is untyped (Mixed), so match either form. */
  function project() {
    return { $in: [projectId, new Types.ObjectId(projectId)] };
  }

  /** Whether the Project got this Notification Type, waiting a little for the runner's notify. */
  async function typeRegistered(key: string) {
    const found = await waitFor(async () => {
      const types = await app.get(getModelToken(NotificationType.name)).find({ projectId: project(), key }).lean();
      return types.length > 0 ? true : null;
    }, { timeoutMs: 10000, intervalMs: 100 }).catch(() => null);
    return found === true;
  }

  it('streams a finished deployment log over SSE', async () => {
    const d = await deployments.findOne({ projectId, status: 'succeeded' }).lean();
    const res = await agent.get(`/deployments/${d!._id}/stream`).buffer(true).parse((r, cb) => {
      let body = '';
      r.on('data', (c: Buffer) => (body += c.toString()));
      r.on('end', () => cb(null, body));
    });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: state');
    expect(res.body).toContain('event: log');
    expect(res.body).toContain('event: end');
    expect(res.body).not.toContain(SECRET);
  });

  it('says when env changes are not in the running deployment yet', async () => {
    expect((await appOf(projectId)).currentDeploymentId).toBeTruthy();
    expect((await agent.get(`/projects/${projectId}?tab=env`)).text).not.toContain('id="env-not-applied"');

    // A save after the running deployment started is pending, on the file and in the Overview
    await agent.post(`/projects/${projectId}/app/env-files`).type('form').send({ _csrf: csrf, name: 'extra.env', content: 'FEATURE_X=1\n', runtime: 'on' });
    const saved = await appOf(projectId);
    expect(saved.envChangedAt).toBeTruthy();
    let env = (await agent.get(`/projects/${projectId}?tab=env`)).text;
    expect(env).toContain('id="env-not-applied"');
    expect(env).toContain('<span class="num">1</span> file not yet applied');
    expect(env).toContain('Saved after the running deployment; deploy to apply');
    expect(env).toContain('form="deploy-form"');
    const overview = (await agent.get(`/projects/${projectId}`)).text;
    expect(overview).toContain('Env not applied');
    expect(overview).toContain('extra.env was saved after the running deployment started');

    // A deletion leaves no file to stamp; envChangedAt still says so
    const extra = saved.envFiles.find((f) => f.name === 'extra.env')!;
    await agent.post(`/projects/${projectId}/app/env-files/${extra._id}/delete`).type('form').send({ _csrf: csrf });
    const deleted = await appOf(projectId);
    expect(deleted.envFiles.map((f) => f.name)).toEqual(['.env']);
    expect(deleted.envChangedAt!.getTime()).toBeGreaterThan(saved.envChangedAt!.getTime());
    env = (await agent.get(`/projects/${projectId}?tab=env`)).text;
    expect(env).toContain('Changes not yet applied');
    expect(env).not.toContain('deploy to apply</span>');
  });

  it('a failing build fails the deployment, skips the servers and still removes the workspace', async () => {
    hosts.build.buildFails = true;
    build.reset();
    const d = await finished(await deploy());
    hosts.build.buildFails = false;
    expect(d.status).toBe('failed');
    expect(d.error).toMatch(/docker build .* failed \(exit 1\)/);
    expect(d.steps.find((s) => s.key === 'build')!.status).toBe('failed');
    expect(d.steps.find((s) => s.key === 'deploy')!.status).toBe('skipped');
    expect(d.targets.map((t) => t.status)).toEqual(['skipped', 'skipped']);
    expect(build.find('rm -rf -- /tmp/devpulse-build-Ab12Cd34')).toHaveLength(1);
    expect(await typeRegistered('deploy.failed')).toBe(true);
  }, LONG);

  it('runs one deployment at a time; a second request while one waits joins it', async () => {
    // A monorepo's second app is a Project of its own, from the same repo
    const webId = await newProject('Web', `${SLUG}-web`);
    const other = await setUpApp(webId, { dockerfile: 'apps/web/Dockerfile', runServerIds: [runIds[1]] });
    expect(other.status).toBe(302);

    hosts.build.buildDelayMs = 1500;
    const first = await deploy();
    await waitFor(async () => (await deploymentOf(first))?.status === 'building');
    const second = await deploy(webId);
    const again = await deploy(webId);
    expect(again).toBe(second); // merged into the waiting one

    const list = await agent.get('/deployments');
    expect(list.text).toMatch(/Queue[\s\S]*1 running · 1 waiting/);

    const [a, b] = [await finished(first), await finished(second)];
    hosts.build.buildDelayMs = 0;
    expect(a.status).toBe('succeeded');
    expect(b.status).toBe('succeeded');
    // The new deployment read the current env files, so nothing is pending
    expect((await agent.get(`/projects/${projectId}?tab=env`)).text).not.toContain('id="env-not-applied"');
    expect(b.startedAt!.getTime()).toBeGreaterThanOrEqual(a.finishedAt!.getTime());
  }, LONG);

  it('cancels a waiting deployment at once and a running one mid-build', async () => {
    hosts.build.buildDelayMs = 8000;
    build.reset();
    const running = await deploy();
    await waitFor(async () => build.find('docker build').length > 0, { timeoutMs: 15000 });
    const waitingWeb = await deploy((await projects.findOne({ slug: `${SLUG}-web` }).lean())!._id.toString());

    await agent.post(`/deployments/${waitingWeb}/cancel`).type('form').send({ _csrf: csrf });
    expect((await deploymentOf(waitingWeb))!.status).toBe('cancelled');

    const started = Date.now();
    await agent.post(`/deployments/${running}/cancel`).type('form').send({ _csrf: csrf });
    const d = await finished(running);
    hosts.build.buildDelayMs = 0;
    expect(d.status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(6000);
    expect(d.steps.find((s) => s.key === 'build')!.status).toBe('cancelled');
    expect(build.find('docker build')[0].closedEarly).toBe(true);
    expect(build.find('rm -rf -- /tmp/devpulse-build-Ab12Cd34')).toHaveLength(1);
  }, LONG);

  it('fails when containers exit with an error, with their logs in the log', async () => {
    hosts.runA.psReply = '{"Service":"app","State":"exited","ExitCode":1}\n';
    const d = await finished(await deploy());
    hosts.runA.psReply = '{"Service":"app","State":"running","Health":""}\n';
    expect(d.status).toBe('failed');
    expect(d.error).toMatch(/e2e-dep-run-a: containers failed \(app: exited code 1\)/);
    expect(d.targets.map((t) => t.status)).toEqual(['failed', 'skipped']);
  }, LONG);

  it("fails with the fix when a run server can't write its deploy directory", async () => {
    const original = hosts.runB.handler;
    hosts.runB.handler = (e) => (e.command.includes('mkdir -p -- "$1" && test -w "$1"') ? { stderr: "mkdir: cannot create directory '/opt/devpulse': Permission denied\n", code: 1 } : original(e));
    runB.reset();
    try {
      const d = await finished(await deploy());
      expect(d.status).toBe('failed');
      expect(d.error).toContain(`${PREFIX}run-b: deploy can't write /opt/devpulse. On the server, run: sudo mkdir -p /opt/devpulse && sudo chown -R deploy /opt/devpulse`);
      expect(d.targets.map((t) => t.status)).toEqual(['succeeded', 'failed']);
      expect(runB.find('compose.yaml')).toHaveLength(0);
    } finally {
      hosts.runB.handler = original;
    }
  }, LONG);

  it('rolls back to an earlier image without building', async () => {
    hosts.build.sha = SHA2;
    const latest = await finished(await deploy());
    expect(latest.status).toBe('succeeded');
    const first = await deployments.findOne({ projectId, status: 'succeeded', 'commit.sha': SHA1 }).sort({ createdAt: 1 }).lean();
    build.reset();
    runA.reset();
    const d = await finished(await deploy(projectId, 'rollback', { deploymentId: first!._id.toString() }));
    expect(d.status).toBe('succeeded');
    expect(d.trigger).toBe('rollback');
    expect(d.imageTag).toBe(first!.imageTag);
    expect(d.steps.map((s) => s.key)).toEqual(['transfer', 'deploy', 'cleanup']);
    expect(build.find('git clone')).toHaveLength(0);
    expect(runA.find('docker load')).toHaveLength(0); // still on the server
    expect((await appOf(projectId)).currentImageTag).toBe(first!.imageTag);
  }, LONG);

  it('stops the app with compose down on every run server', async () => {
    runA.reset();
    runB.reset();
    const d = await finished(await deploy(projectId, 'stop'));
    expect(d.status).toBe('succeeded');
    expect(runA.find('down --remove-orphans')).toHaveLength(1);
    expect(runB.find('down --remove-orphans')).toHaveLength(1);
    const svc = await appOf(projectId);
    expect(svc!.currentDeploymentId).toBeNull();
    expect(svc!.currentImageTag).toBeTruthy();
  }, LONG);

  it('marks deployments a restart interrupted as failed', async () => {
    const orphan = await deployments.create({
      projectId, trigger: 'manual', triggeredBy: 'admin', branch: 'main', status: 'building', startedAt: new Date(),
      steps: [{ key: 'build', label: 'Build image', status: 'running' }], targets: [],
    });
    await app.get(DeploymentsService).recover();
    const d = await deploymentOf(orphan._id.toString());
    expect(d!.status).toBe('failed');
    expect(d!.error).toMatch(/Interrupted/);
    expect(d!.steps[0].status).toBe('failed');
  });

  it('a git push webhook checks the signature, filters branch and paths, and queues the commit', async () => {
    const secret = (await app.get(ProjectAppsService).setWebhook(projectId, { enabled: true, watchPaths: 'apps/api/**\nlibs/**' }))!;
    expect(secret).toBeTruthy();
    const hookId = (await appOf(projectId)).webhook!.id!;
    const url = `/api/v1/deploy-hooks/${hookId}`;
    const push = (ref: string, files: string[], sha = SHA2) => JSON.stringify({
      ref, after: sha, deleted: false,
      head_commit: { id: sha, message: 'feat: webhook deploy', author: { name: 'Rina' } },
      commits: [{ id: sha, added: [], removed: [], modified: files }],
    });
    const github = (body: string, event = 'push', key = secret) => request(app.getHttpServer()).post(url)
      .set('content-type', 'application/json')
      .set('x-github-event', event)
      .set('x-hub-signature-256', `sha256=${createHmac('sha256', key).update(body).digest('hex')}`)
      .send(body);

    expect((await request(app.getHttpServer()).post('/api/v1/deploy-hooks/' + 'f'.repeat(32)).send('{}')).status).toBe(404);
    expect((await github(push('refs/heads/main', ['apps/api/main.ts']), 'push', 'wrong-secret')).status).toBe(401);
    const unsigned = await request(app.getHttpServer()).post(url).set('content-type', 'application/json').set('x-github-event', 'push').send('{}');
    expect(unsigned.status).toBe(401);

    const ping = await github(JSON.stringify({ zen: 'Keep it simple' }), 'ping');
    expect(ping.status).toBe(202);
    expect(ping.body.message).toBe('pong');

    const branch = await github(push('refs/heads/develop', ['apps/api/main.ts']));
    expect(branch.body).toMatchObject({ status: 'skipped', reason: 'branch' });
    const paths = await github(push('refs/heads/main', ['apps/web/page.tsx', 'README.md']));
    expect(paths.body).toMatchObject({ status: 'skipped', reason: 'paths' });
    const tag = await github(push('refs/tags/v1.0.0', ['apps/api/main.ts']));
    expect(tag.body).toMatchObject({ status: 'skipped', reason: 'ref' });

    hosts.build.sha = SHA2;
    build.reset();
    const queued = await github(push('refs/heads/main', ['libs/db/index.ts']));
    expect(queued.status).toBe(202);
    expect(queued.body.status).toBe('queued');
    const done = await finished(queued.body.deploymentId);
    expect(done.status).toBe('succeeded');
    expect(done.trigger).toBe('webhook');
    expect(done.commit?.sha).toBe(SHA2);
    expect(build.find('git clone')[0].command).toContain(SHA2);

    // GitLab sends the secret as a plain token header
    hosts.build.sha = SHA1;
    const gitlab = await request(app.getHttpServer()).post(url)
      .set('content-type', 'application/json')
      .set('x-gitlab-event', 'Push Hook')
      .set('x-gitlab-token', secret)
      .send(JSON.stringify({
        object_kind: 'push', ref: 'refs/heads/main', checkout_sha: SHA1, after: SHA1,
        commits: [{ id: SHA1, message: 'fix: gitlab', author: { name: 'Tomal' }, added: ['apps/api/x.ts'], modified: [], removed: [] }],
      }));
    expect(gitlab.body.status).toBe('queued');
    expect((await finished(gitlab.body.deploymentId)).commit?.sha).toBe(SHA1);
    expect((await request(app.getHttpServer()).post(url).set('x-gitlab-event', 'Push Hook').set('x-gitlab-token', 'nope').send('{}')).status).toBe(401);
  }, LONG);

  it('builds and runs from the compose file in the repo; a rollback runs the file that came with the image', async () => {
    const COMPOSE = [
      'services:',
      '  api:',
      '    build:',
      '      context: .',
      '      target: runtime',
      '    image: school/api:latest',
      '    env_file: [.env]',
      '    ports: ["127.0.0.1:${HOST_PORT:-3002}:3000"]',
      '  worker:',
      '    image: school/api:latest',
      '    command: node worker.js',
      '  web:',
      '    build: ./web',
      '  redis:',
      '    image: redis:7',
      '',
    ].join('\n');
    hosts.build.compose = COMPOSE;
    hosts.build.sha = SHA1;
    const repoId = await newProject('Repo', `${SLUG}-repo`);
    const created = await setUpApp(repoId, { dockerfile: 'Dockerfile', runServerIds: [runIds[1]], composeSource: 'repo', composeService: 'api' });
    expect(created.status).toBe(302);
    const svc = await appOf(repoId);
    expect(svc).toMatchObject({ composeSource: 'repo', composePath: '', composeService: 'api' });
    await agent.post(`/projects/${repoId}/app/env-files`).type('form').send({ _csrf: csrf, name: '.env', content: `DB_PASSWORD=${SECRET}\nHOST_PORT=3002\n`, runtime: 'on' });

    build.reset();
    runB.reset();
    const d = await finished(await deploy(repoId));
    expect(d.error).toBeNull();
    expect(d.status).toBe('succeeded');

    // Build server: reads the file, writes .env next to it, builds the app with compose
    expect(build.find('DEVPULSE_COMPOSE')[0].command).toContain('/tmp/devpulse-build-Ab12Cd34/src');
    expect(build.find('/tmp/devpulse-build-Ab12Cd34/src/.env')[0].stdin.toString()).toContain(SECRET);
    expect(hosts.build.buildFile).toContain(`image: ${d.imageTag}`);
    expect(hosts.build.buildFile).toContain('target: runtime');
    expect(hosts.build.buildFile).not.toContain('web:');
    const composeBuild = build.execs.find((e) => / build api$/.test(e.command))!;
    expect(composeBuild.pty).toBe(true);
    expect(composeBuild.command).toContain(`-p devpulse-${SLUG}-repo-app`); // <project slug>-app
    expect(composeBuild.command).not.toContain(SECRET);
    expect(build.find('docker build')).toHaveLength(0);

    // Run server: the app and the worker run the built image; web is left out
    const runFile = runB.find(`/opt/devpulse/${SLUG}-repo/app/compose.yaml`)[0].stdin.toString();
    expect(runFile.match(/image: \$\{DEVPULSE_IMAGE\}/g)).toHaveLength(2);
    expect(runFile).not.toContain('build:');
    expect(runFile).not.toContain('web:');
    expect(runFile).toContain('redis:7');
    expect(runFile).toContain('${HOST_PORT:-3002}');
    expect(d.composeFile).toBe(runFile);
    expect(d.log).toContain('Using docker-compose.yml from the repo: "api" runs the built image, and so does worker');
    expect(d.log).toContain('Leaving out web');

    const tab = await agent.get(`/projects/${repoId}?tab=compose`);
    expect(tab.text).toContain('id="deployed-compose"');
    expect(tab.text).toContain('pull_policy: never');
    expect(tab.text).toMatch(/value="repo"\s+checked/);

    // The repo changes; a rollback still runs the file that came with the old image
    hosts.build.compose = COMPOSE.replace('redis:7', 'redis:8');
    hosts.build.sha = SHA2;
    const second = await finished(await deploy(repoId));
    expect(second.status).toBe('succeeded');
    expect(second.composeFile).toContain('redis:8');
    runB.reset();
    const back = await finished(await deploy(repoId, 'rollback', { deploymentId: d._id.toString() }));
    expect(back.status).toBe('succeeded');
    expect(back.composeFile).toBe(d.composeFile);
    expect(runB.find(`/opt/devpulse/${SLUG}-repo/app/compose.yaml`)[0].stdin.toString()).toContain('redis:7');

    // A compose file Dev Pulse can't use fails the build step with the reason
    hosts.build.compose = 'services:\n  redis:\n    image: redis\n';
    const bad = await finished(await deploy(repoId));
    expect(bad.status).toBe('failed');
    expect(bad.error).toMatch(/docker-compose\.yml has no service "api" \(it has redis\)/);
    expect(bad.steps.find((s) => s.key === 'build')!.status).toBe('failed');
    hosts.build.sha = SHA1;
  }, LONG);

  it('switches an app between the repo file and one written in Dev Pulse', async () => {
    const save = (body: Record<string, string>) => agent.post(`/projects/${projectId}/app/compose`).type('form').send({ _csrf: csrf, ...body });
    await save({ composeSource: 'repo', composePath: 'apps/api/compose.yaml', composeService: 'api', compose: 'not: checked' });
    let svc = await appOf(projectId);
    expect(svc).toMatchObject({ composeSource: 'repo', composePath: 'apps/api/compose.yaml', composeService: 'api' });
    expect(svc.compose).toContain('${DEVPULSE_IMAGE}'); // kept for a switch back
    expect((await agent.get(`/projects/${projectId}?tab=settings`)).text).toContain('id="dockerfile-note"');

    await save({ composeSource: 'repo', composePath: '/etc/compose.yml' });
    expect((await appOf(projectId)).composePath).toBe('apps/api/compose.yaml');

    await save({ composeSource: 'panel', compose: 'services:\n  app:\n    build: .\n' });
    expect((await appOf(projectId)).composeSource).toBe('repo'); // invalid file: nothing saved
    await save({ composeSource: 'panel', compose: 'services:\n  app:\n    image: ${DEVPULSE_IMAGE}\n' });
    svc = await appOf(projectId);
    expect(svc.composeSource).toBe('panel');
    expect(svc.compose).toBe('services:\n  app:\n    image: ${DEVPULSE_IMAGE}\n');
  });

  it('pages render without inline scripts and need a login', async () => {
    const d = await deployments.findOne({ projectId }).lean();
    const bad = (await projects.findOne({ slug: `${SLUG}-bad` }).lean())!._id.toString();
    const urls = [
      '/projects', `/projects/${bad}/app/new`, `/projects/${bad}?tab=app`, '/deployments', `/deployments/${d!._id}`,
      ...['overview', 'app', 'deployments', 'logs', 'env', 'repos', 'compose', 'webhook', 'settings'].map((t) => `/projects/${projectId}?tab=${t}`),
    ];
    for (const url of urls) {
      const res = await agent.get(url);
      expect(res.status).toBe(200);
      expect(res.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(res.text).not.toMatch(/\son[a-z]+=/i);
      expect(res.text).not.toMatch(/\sstyle=/i);
      expect(res.text).not.toContain(SECRET);
    }
    expect((await request(app.getHttpServer()).get(`/deployments/${d!._id}/stream`)).status).toBe(302);
    expect((await agent.post(`/projects/${projectId}/app/deploy`).type('form').send({})).status).toBe(403);
  });

  it('old /services links redirect to the Project', async () => {
    expect((await agent.get('/services')).headers.location).toBe('/projects');
    await projects.updateOne({ _id: projectId }, { $set: { 'app.legacyServiceId': new Types.ObjectId('0123456789abcdef01234567') } });
    const old = await agent.get('/services/0123456789abcdef01234567?tab=overview');
    expect(old.status).toBe(301);
    expect(old.headers.location).toBe(`/projects/${projectId}?tab=app`);
    expect((await agent.get('/services/fedcba9876543210fedcba98')).headers.location).toBe('/projects');
  });
});
