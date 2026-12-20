import crypto from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { ServersService } from '../servers/servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';
import { composeError, defaultCompose } from '../../common/methods/compose-file';
import { isComposePath, isComposeServiceName } from '../../common/methods/repo-compose';
import { envKeys } from '../../common/methods/log-masker';
import { isBranchName, isDomain, isPort, isRelativePath, isSshRepoUrl, splitList } from '../../common/methods/deploy-validators';
import { gitLsRemoteCommand } from './git-remote';
import { Project, ProjectDocument } from './schemas/project.schema';
import type { ProjectAppView } from './interfaces/project-app-view.interface';
import type {
  AppSettingsInput,
  ComposeInput,
  EnvFileInput,
  NewAppInput,
  RepoInput,
  WebhookInput,
} from './interfaces/app-input.interface';
import type { DecryptedEnvFile } from './interfaces/decrypted-env-file.interface';
import type { RepoAccessResult } from './interfaces/repo-access-result.interface';

const MAX_ENV_FILE_BYTES = 64 * 1024;
const MAX_EXTRA_REPOS = 10;
const MAX_ENV_FILES = 20;
const ACTIVE_STATUSES = ['queued', 'building', 'transferring', 'deploying'];
/** Every new app is `<project slug>/app` on the servers. */
const NEW_APP_SLUG = 'app';

type LeanProject = Project & { _id: Types.ObjectId };

/** A Project as read with `.lean()`, turned into its app view; null when it has no app. */
export function toAppView(project: LeanProject | null): ProjectAppView | null {
  if (!project?.app) return null;
  return { ...project.app, _id: project._id, projectId: project._id, name: project.name, projectSlug: project.slug };
}

/**
 * The deployable app of a Project (it used to be a separate Service). All of
 * it lives in `projects.app`; every method takes the Project id.
 */
@Injectable()
export class ProjectAppsService {
  constructor(
    @InjectModel(Project.name) private readonly model: Model<ProjectDocument>,
    private readonly config: AppConfigService,
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
  ) {}

  /** Every Project that has an app, by name. */
  async findAll(): Promise<ProjectAppView[]> {
    const projects = (await this.model.find({ app: { $ne: null } }).sort({ name: 1 }).lean().exec()) as LeanProject[];
    return projects.map((p) => toAppView(p)!);
  }

  async findById(projectId: string | Types.ObjectId): Promise<ProjectAppView | null> {
    if (!isValidObjectId(projectId)) return null;
    return toAppView((await this.model.findById(projectId).lean().exec()) as LeanProject | null);
  }

  async getById(projectId: string | Types.ObjectId): Promise<ProjectAppView> {
    const app = await this.findById(projectId);
    if (!app) throw new NotFoundException('This Project has no deployment set up');
    return app;
  }

  async findByWebhookId(hookId: string): Promise<ProjectAppView | null> {
    if (!/^[a-f0-9]{32}$/.test(hookId)) return null;
    return toAppView((await this.model.findOne({ 'app.webhook.id': hookId }).lean().exec()) as LeanProject | null);
  }

  /** The Project a pre-merge Service id became, for redirecting old links. */
  async findByLegacyServiceId(serviceId: string): Promise<Types.ObjectId | null> {
    if (!isValidObjectId(serviceId)) return null;
    const p = await this.model.findOne({ 'app.legacyServiceId': new Types.ObjectId(serviceId) }).select('_id').lean().exec();
    return (p?._id as Types.ObjectId | undefined) ?? null;
  }

  /** Sets up deployment for a Project that has none yet. */
  async create(projectId: string, input: NewAppInput): Promise<ProjectAppView> {
    const project = isValidObjectId(projectId) ? await this.model.findById(projectId).lean().exec() : null;
    if (!project) throw new NotFoundException('Project not found');
    if (project.app) throw new ConflictException('This Project already has a deployment set up');
    const repo = await this.validRepo(input.repo);
    const build = await this.validBuild(input.buildServerId, input.dockerfile, input.context);
    const runServerIds = await this.validRunServers(input.runServerIds);
    const appPort = this.optionalPort(input.appPort, 'App port');
    const containerPort = this.optionalPort(input.containerPort, 'Container port');
    const domains = this.validDomains(input.domains);
    const composeSettings = this.validComposeSettings(input.composeSource, input.composePath, input.composeService);

    const app = {
      namespace: project.slug,
      slug: NEW_APP_SLUG,
      legacyServiceId: null,
      repo,
      extraRepos: [],
      build,
      runServerIds,
      // Kept as the starting point even in repo mode, for a switch to panel mode
      compose: defaultCompose(appPort, containerPort ?? appPort),
      ...composeSettings,
      envFiles: [],
      webhook: { enabled: false, id: null, secretEncrypted: null, watchPaths: [] },
      domains,
      appPort,
      healthTimeoutSec: 60,
      keepImages: 3,
      currentDeploymentId: null,
      currentImageTag: null,
      createdAt: new Date(),
    };
    // Only when still empty, so two submits never overwrite each other
    const result = await this.model.updateOne({ _id: project._id, app: null }, { $set: { app } }).exec();
    if (result.modifiedCount === 0) throw new ConflictException('This Project already has a deployment set up');
    return this.getById(project._id);
  }

  async updateSettings(projectId: string, input: AppSettingsInput) {
    await this.getById(projectId);
    const build = await this.validBuild(input.buildServerId, input.dockerfile, input.context);
    const healthTimeoutSec = Number(input.healthTimeoutSec);
    if (!Number.isInteger(healthTimeoutSec) || healthTimeoutSec < 5 || healthTimeoutSec > 900) {
      throw new BadRequestException('Health timeout must be 5 to 900 seconds');
    }
    const keepImages = Number(input.keepImages);
    if (!Number.isInteger(keepImages) || keepImages < 1 || keepImages > 20) {
      throw new BadRequestException('Images to keep must be 1 to 20');
    }
    await this.setApp(projectId, {
      build,
      runServerIds: await this.validRunServers(input.runServerIds),
      domains: this.validDomains(input.domains),
      appPort: this.optionalPort(input.appPort, 'App port'),
      healthTimeoutSec,
      keepImages,
    });
  }

  async updateRepo(projectId: string, input: RepoInput) {
    await this.getById(projectId);
    await this.setApp(projectId, { repo: await this.validRepo(input) });
  }

  async addExtraRepo(projectId: string, input: RepoInput & { path: string }) {
    const app = await this.getById(projectId);
    if (app.extraRepos.length >= MAX_EXTRA_REPOS) throw new BadRequestException(`At most ${MAX_EXTRA_REPOS} extra repos`);
    const repo = await this.validRepo(input);
    const path = (input.path || '').trim().replace(/\/+$/, '');
    if (!isRelativePath(path) || path === '.') {
      throw new BadRequestException('Path: a folder inside the checkout, such as libs/shared (no leading / or ..)');
    }
    if (app.extraRepos.some((r) => r.path === path || r.path.startsWith(`${path}/`) || path.startsWith(`${r.path}/`))) {
      throw new BadRequestException(`Another extra repo already uses ${path}`);
    }
    await this.model.updateOne({ _id: app._id }, { $push: { 'app.extraRepos': { _id: new Types.ObjectId(), ...repo, path } } }).exec();
  }

  async removeExtraRepo(projectId: string, repoId: string) {
    if (!isValidObjectId(repoId) || !isValidObjectId(projectId)) throw new NotFoundException('Repo not found');
    await this.model
      .updateOne({ _id: projectId, app: { $ne: null } }, { $pull: { 'app.extraRepos': { _id: new Types.ObjectId(repoId) } } })
      .exec();
  }

  /**
   * Saves where the compose file comes from. In panel mode the file written
   * here is checked and saved; in repo mode it is kept as it was.
   */
  async updateCompose(projectId: string, input: ComposeInput) {
    await this.getById(projectId);
    const settings = this.validComposeSettings(input.source, input.path, input.service);
    const fields: Record<string, unknown> = { ...settings };
    if (settings.composeSource === 'panel') {
      const compose = (input.text || '').replace(/\r\n/g, '\n');
      const error = composeError(compose);
      if (error) throw new BadRequestException(error);
      fields.compose = compose;
    }
    await this.setApp(projectId, fields);
  }

  private validComposeSettings(source: string | undefined, path: string | undefined, service: string | undefined) {
    const composeSource = source === 'repo' ? 'repo' : 'panel';
    const composePath = (path || '').trim().replace(/^\.\//, '');
    const composeService = (service || '').trim();
    if (composePath && !isComposePath(composePath)) {
      throw new BadRequestException('Compose file: a .yml or .yaml path in the repo, such as docker-compose.yml or apps/api/compose.yaml');
    }
    if (composeService && !isComposeServiceName(composeService)) {
      throw new BadRequestException('Compose service: the service name as written in the compose file, such as api');
    }
    return { composeSource, composePath, composeService } as const;
  }

  /** Adds an env file, or updates one (blank content keeps the stored values). */
  async saveEnvFile(projectId: string, input: EnvFileInput) {
    const app = await this.getById(projectId);
    const name = (input.name || '').trim();
    if (!/^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/.test(name) || name === '.' || name === '..' || name === 'compose.yaml') {
      throw new BadRequestException('File name: letters, numbers, dots, dashes or underscores, e.g. .env or app.env');
    }
    const buildPath = (input.buildPath || '').trim() || null;
    if (buildPath && !isRelativePath(buildPath)) {
      throw new BadRequestException('Build path: a file path inside the checkout, e.g. apps/web/.env.production');
    }
    if (!input.runtime && !buildPath) throw new BadRequestException('Use the file at runtime, at build time, or both');
    const content = (input.content ?? '').replace(/\r\n/g, '\n');
    if (Buffer.byteLength(content) > MAX_ENV_FILE_BYTES) throw new BadRequestException('Env files are limited to 64 KB');

    const existing = input.fileId ? app.envFiles.find((f) => f._id.toString() === input.fileId) : null;
    if (input.fileId && !existing) throw new NotFoundException('Env file not found');
    if (app.envFiles.some((f) => f.name === name && f._id.toString() !== input.fileId)) {
      throw new BadRequestException(`There is already an env file named ${name}`);
    }
    if (!existing && app.envFiles.length >= MAX_ENV_FILES) throw new BadRequestException(`At most ${MAX_ENV_FILES} env files`);
    if (!existing && !content.trim()) throw new BadRequestException('Paste the file content');

    const now = new Date();
    const fields: Record<string, unknown> = { name, runtime: !!input.runtime, buildPath, updatedAt: now };
    if (content.trim()) {
      fields.contentEncrypted = encryptSecret(content, this.config.encryptionKey);
      fields.keys = envKeys(content);
    }
    if (existing) {
      const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`app.envFiles.$.${k}`, v]));
      await this.model.updateOne({ _id: app._id, 'app.envFiles._id': existing._id }, { $set: { ...set, 'app.envChangedAt': now } }).exec();
    } else {
      await this.model
        .updateOne({ _id: app._id }, { $push: { 'app.envFiles': { _id: new Types.ObjectId(), ...fields } }, $set: { 'app.envChangedAt': now } })
        .exec();
    }
  }

  async deleteEnvFile(projectId: string, fileId: string) {
    if (!isValidObjectId(fileId) || !isValidObjectId(projectId)) throw new NotFoundException('Env file not found');
    await this.model
      .updateOne(
        { _id: projectId, 'app.envFiles._id': new Types.ObjectId(fileId) },
        { $pull: { 'app.envFiles': { _id: new Types.ObjectId(fileId) } }, $set: { 'app.envChangedAt': new Date() } },
      )
      .exec();
  }

  /** One env file with its content, for an admin who confirmed their password. */
  async revealEnvFile(projectId: string, fileId: string): Promise<{ name: string; content: string; projectName: string }> {
    const app = await this.getById(projectId);
    const file = isValidObjectId(fileId) ? app.envFiles.find((f) => f._id.toString() === fileId) : null;
    if (!file) throw new NotFoundException('Env file not found');
    return { name: file.name, content: decryptSecret(file.contentEncrypted, this.config.encryptionKey, envFileLabel(file.name, app.name)), projectName: app.name };
  }

  /** Every env file with its content, for a deployment only. */
  decryptEnvFiles(app: ProjectAppView): DecryptedEnvFile[] {
    return app.envFiles.map((f) => ({
      name: f.name,
      content: decryptSecret(f.contentEncrypted, this.config.encryptionKey, envFileLabel(f.name, app.name)),
      runtime: f.runtime,
      buildPath: f.buildPath,
    }));
  }

  /** Turns the webhook on or off. Returns the secret when one was created. */
  async setWebhook(projectId: string, input: WebhookInput): Promise<string | null> {
    const app = await this.getById(projectId);
    const watchPaths = splitList(input.watchPaths).slice(0, 50);
    for (const p of watchPaths) {
      if (!/^[A-Za-z0-9._@+/*!-]+$/.test(p) || p.startsWith('/') || p.split('/').includes('..')) {
        throw new BadRequestException(`"${p}" is not a valid path pattern (e.g. apps/web/** or libs/**)`);
      }
    }
    let secret: string | null = null;
    const set: Record<string, unknown> = { 'webhook.enabled': input.enabled, 'webhook.watchPaths': watchPaths };
    if (input.enabled && !app.webhook?.id) {
      secret = crypto.randomBytes(24).toString('base64url');
      set['webhook.id'] = crypto.randomBytes(16).toString('hex');
      set['webhook.secretEncrypted'] = encryptSecret(secret, this.config.encryptionKey);
    }
    await this.setApp(projectId, set);
    return secret;
  }

  /** Scanned nginx sites serving this app's domains. */
  nginxSites(projectId: string | Types.ObjectId) {
    return this.model.db
      .collection('nginx_sites')
      .find({ projectId: new Types.ObjectId(projectId) }, { projection: { content: 0 } })
      .sort({ path: 1 })
      .toArray();
  }

  /** A new secret (and URL) for the webhook; the old ones stop working. */
  async regenerateWebhook(projectId: string): Promise<string> {
    await this.getById(projectId);
    const secret = crypto.randomBytes(24).toString('base64url');
    await this.setApp(projectId, {
      'webhook.id': crypto.randomBytes(16).toString('hex'),
      'webhook.secretEncrypted': encryptSecret(secret, this.config.encryptionKey),
    });
    return secret;
  }

  webhookSecret(app: ProjectAppView): string | null {
    return app.webhook?.secretEncrypted
      ? decryptSecret(app.webhook.secretEncrypted, this.config.encryptionKey, `the webhook secret of Project "${app.name}"`)
      : null;
  }

  /**
   * Runs `git ls-remote` for every repo from the build Server, with each
   * repo's own deploy key, to prove access and that the branch exists.
   */
  async testRepoAccess(projectId: string): Promise<RepoAccessResult[]> {
    const app = await this.getById(projectId);
    const server = await this.servers.getById(app.build.serverId);
    const repos = [{ label: 'Main repo', ...app.repo }, ...app.extraRepos.map((r) => ({ label: r.path, ...r }))];
    return Promise.all(
      repos.map(async (r): Promise<RepoAccessResult> => {
        try {
          const result = await this.servers.exec(server, gitLsRemoteCommand(r.url, r.branch), {
            stdin: await this.keys.privateKey(r.sshKeyId),
            timeoutMs: 30_000,
          });
          if (result.code === 0) {
            const sha = result.stdout.trim().split(/\s+/)[0] ?? '';
            return { label: r.label, url: r.url, branch: r.branch, ok: true, detail: `${r.branch} is at ${sha.slice(0, 7)}` };
          }
          const out = `${result.stderr}\n${result.stdout}`;
          const detail =
            result.code === 2
              ? `Branch "${r.branch}" not found`
              : /Permission denied|Could not read from remote|access denied|not found/i.test(out)
                ? 'Access denied: add the deploy key to the repo'
                : /Host key verification failed/i.test(out)
                  ? 'The git host\'s key changed on the build server (known_hosts)'
                  : out.trim().split('\n').pop()?.slice(0, 200) || `git exited with ${result.code}`;
          return { label: r.label, url: r.url, branch: r.branch, ok: false, detail };
        } catch (err) {
          return { label: r.label, url: r.url, branch: r.branch, ok: false, detail: (err as Error).message };
        }
      }),
    );
  }

  /**
   * Removes the Project's deployment setup and its Deployments. The Project
   * and its notification setup stay; containers on servers are left running.
   */
  async remove(projectId: string) {
    const app = await this.getById(projectId);
    const db = this.model.db;
    const active = await db.collection('deployments').countDocuments({ projectId: app._id, status: { $in: ACTIVE_STATUSES } });
    if (active) throw new ConflictException('A deployment of this Project is queued or running; cancel it first');
    await db.collection('deployments').deleteMany({ projectId: app._id });
    await db.collection('nginx_sites').updateMany({ projectId: app._id }, { $set: { projectId: null } });
    await this.model.updateOne({ _id: app._id }, { $set: { app: null } }).exec();
  }

  /** After a stop: nothing runs, but the image stays available to redeploy. */
  async clearCurrent(projectId: Types.ObjectId) {
    await this.setApp(projectId, { currentDeploymentId: null });
  }

  async setCurrent(projectId: Types.ObjectId, deploymentId: Types.ObjectId, imageTag: string) {
    await this.setApp(projectId, { currentDeploymentId: deploymentId, currentImageTag: imageTag });
  }

  /** `$set` of fields inside `app`, only while the Project still has one. */
  private async setApp(projectId: string | Types.ObjectId, fields: Record<string, unknown>) {
    const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`app.${k}`, v]));
    await this.model.updateOne({ _id: projectId, app: { $ne: null } }, { $set: set }).exec();
  }

  private async validRepo(input: RepoInput) {
    const url = (input.url || '').trim();
    if (!isSshRepoUrl(url)) {
      throw new BadRequestException('Repo URL must be an SSH URL such as git@github.com:org/app.git');
    }
    const branch = (input.branch || '').trim();
    if (!isBranchName(branch)) throw new BadRequestException(`"${branch}" is not a valid branch name`);
    if (!isValidObjectId(input.sshKeyId) || !(await this.keys.findById(input.sshKeyId))) {
      throw new BadRequestException('Choose a deploy key');
    }
    return { url, branch, sshKeyId: new Types.ObjectId(input.sshKeyId) };
  }

  private async validBuild(serverId: string, dockerfile: string, context: string) {
    const server = isValidObjectId(serverId) ? await this.servers.findById(serverId) : null;
    if (!server || !server.roles.includes('build')) throw new BadRequestException('Choose a build server');
    const df = (dockerfile || 'Dockerfile').trim();
    const ctx = (context || '.').trim().replace(/\/+$/, '') || '.';
    if (!isRelativePath(df)) throw new BadRequestException('Dockerfile: a path inside the repo, e.g. apps/api/Dockerfile');
    if (!isRelativePath(ctx)) throw new BadRequestException('Build context: a folder inside the repo, or . for the root');
    return { serverId: server._id, dockerfile: df, context: ctx };
  }

  private async validRunServers(ids: string[]) {
    const unique = [...new Set(ids)].filter((id) => isValidObjectId(id));
    if (unique.length === 0) throw new BadRequestException('Choose at least one run server');
    const found = await Promise.all(unique.map((id) => this.servers.findById(id)));
    if (found.some((s) => !s || !s.roles.includes('run'))) throw new BadRequestException('Every chosen server must have the run role');
    return unique.map((id) => new Types.ObjectId(id));
  }

  private optionalPort(raw: string | number | null | undefined, label: string): number | null {
    if (raw === '' || raw === null || raw === undefined) return null;
    const n = Number(raw);
    if (!isPort(n)) throw new BadRequestException(`${label} must be between 1 and 65535`);
    return n;
  }

  private validDomains(raw: string): string[] {
    const domains = [...new Set(splitList(raw || '').map((d) => d.toLowerCase()))];
    const bad = domains.find((d) => !isDomain(d));
    if (bad) throw new BadRequestException(`"${bad}" is not a valid domain`);
    return domains.slice(0, 20);
  }
}

/** Names an env file in a decrypt error. */
function envFileLabel(file: string, project: string): string {
  return `the env file "${file}" of Project "${project}"`;
}
