import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import type { Connection } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { ProjectsService } from '../projects/projects.service';
import { ServersService } from '../servers/servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';
import { composeError, defaultCompose } from '../../common/methods/compose-file';
import { isComposePath, isComposeServiceName } from '../../common/methods/repo-compose';
import { envKeys } from '../../common/methods/log-masker';
import {
  isBranchName,
  isDomain,
  isPort,
  isRelativePath,
  isSlug,
  isSshRepoUrl,
  splitList,
} from '../../common/methods/deploy-validators';
import { gitLsRemoteCommand } from './git-remote';
import { Service, ServiceDocument } from './schemas/service.schema';
import type { ServiceType } from './interfaces/service-type.interface';
import type {
  ComposeInput,
  EnvFileInput,
  NewServiceInput,
  RepoInput,
  ServiceSettingsInput,
  WebhookInput,
} from './interfaces/service-input.interface';
import type { DecryptedEnvFile } from './interfaces/decrypted-env-file.interface';
import type { RepoAccessResult } from './interfaces/repo-access-result.interface';

const MAX_ENV_FILE_BYTES = 64 * 1024;
const MAX_EXTRA_REPOS = 10;
const MAX_ENV_FILES = 20;
const ACTIVE_STATUSES = ['queued', 'building', 'transferring', 'deploying'];

@Injectable()
export class ServicesService {
  constructor(
    @InjectModel(Service.name) private readonly model: Model<ServiceDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly config: AppConfigService,
    private readonly projects: ProjectsService,
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
  ) {}

  findAll(): Promise<ServiceType[]> {
    return this.model.find().sort({ name: 1 }).lean().exec() as Promise<ServiceType[]>;
  }

  findByProject(projectId: string): Promise<ServiceType[]> {
    if (!isValidObjectId(projectId)) return Promise.resolve([]);
    return this.model.find({ projectId: new Types.ObjectId(projectId) }).sort({ name: 1 }).lean().exec() as Promise<ServiceType[]>;
  }

  async findById(id: string | Types.ObjectId): Promise<ServiceType | null> {
    if (!isValidObjectId(id)) return null;
    return (await this.model.findById(id).lean().exec()) as ServiceType | null;
  }

  async getById(id: string | Types.ObjectId): Promise<ServiceType> {
    const service = await this.findById(id);
    if (!service) throw new NotFoundException('Service not found');
    return service;
  }

  async findByWebhookId(hookId: string): Promise<ServiceType | null> {
    if (!/^[a-f0-9]{32}$/.test(hookId)) return null;
    return (await this.model.findOne({ 'webhook.id': hookId }).lean().exec()) as ServiceType | null;
  }

  async create(input: NewServiceInput): Promise<ServiceType> {
    const project = isValidObjectId(input.projectId) ? await this.projects.findById(input.projectId).catch(() => null) : null;
    if (!project) throw new BadRequestException('Choose a Project');
    const name = this.validName(input.name);
    const slug = (input.slug || '').trim() || this.projects.slugify(name);
    if (!isSlug(slug)) throw new BadRequestException('Slug: lowercase letters, numbers and single dashes, at most 63 characters');
    const repo = await this.validRepo(input.repo);
    const build = await this.validBuild(input.buildServerId, input.dockerfile, input.context);
    const runServerIds = await this.validRunServers(input.runServerIds);
    const appPort = this.optionalPort(input.appPort, 'App port');
    const containerPort = this.optionalPort(input.containerPort, 'Container port');
    const domains = this.validDomains(input.domains);
    const composeSettings = this.validComposeSettings(input.composeSource, input.composePath, input.composeService);

    try {
      const doc = await this.model.create({
        projectId: project._id,
        name,
        slug,
        repo,
        build,
        runServerIds,
        // Kept as the starting point even in repo mode, for a switch to panel mode
        compose: defaultCompose(appPort, containerPort ?? appPort),
        ...composeSettings,
        domains,
        appPort,
      });
      return doc.toObject() as ServiceType;
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`This Project already has a Service with the slug "${slug}"`);
      throw err;
    }
  }

  async updateSettings(id: string, input: ServiceSettingsInput) {
    await this.getById(id);
    const build = await this.validBuild(input.buildServerId, input.dockerfile, input.context);
    const healthTimeoutSec = Number(input.healthTimeoutSec);
    if (!Number.isInteger(healthTimeoutSec) || healthTimeoutSec < 5 || healthTimeoutSec > 900) {
      throw new BadRequestException('Health timeout must be 5 to 900 seconds');
    }
    const keepImages = Number(input.keepImages);
    if (!Number.isInteger(keepImages) || keepImages < 1 || keepImages > 20) {
      throw new BadRequestException('Images to keep must be 1 to 20');
    }
    await this.model
      .updateOne(
        { _id: id },
        {
          $set: {
            name: this.validName(input.name),
            build,
            runServerIds: await this.validRunServers(input.runServerIds),
            domains: this.validDomains(input.domains),
            appPort: this.optionalPort(input.appPort, 'App port'),
            healthTimeoutSec,
            keepImages,
          },
        },
      )
      .exec();
  }

  async updateRepo(id: string, input: RepoInput) {
    await this.getById(id);
    await this.model.updateOne({ _id: id }, { $set: { repo: await this.validRepo(input) } }).exec();
  }

  async addExtraRepo(id: string, input: RepoInput & { path: string }) {
    const service = await this.getById(id);
    if (service.extraRepos.length >= MAX_EXTRA_REPOS) throw new BadRequestException(`At most ${MAX_EXTRA_REPOS} extra repos`);
    const repo = await this.validRepo(input);
    const path = (input.path || '').trim().replace(/\/+$/, '');
    if (!isRelativePath(path) || path === '.') {
      throw new BadRequestException('Path: a folder inside the checkout, such as libs/shared (no leading / or ..)');
    }
    if (service.extraRepos.some((r) => r.path === path || r.path.startsWith(`${path}/`) || path.startsWith(`${r.path}/`))) {
      throw new BadRequestException(`Another extra repo already uses ${path}`);
    }
    await this.model.updateOne({ _id: id }, { $push: { extraRepos: { ...repo, path } } }).exec();
  }

  async removeExtraRepo(id: string, repoId: string) {
    if (!isValidObjectId(repoId)) throw new NotFoundException('Repo not found');
    await this.model.updateOne({ _id: id }, { $pull: { extraRepos: { _id: new Types.ObjectId(repoId) } } }).exec();
  }

  /**
   * Saves where the compose file comes from. In panel mode the file written
   * here is checked and saved; in repo mode it is kept as it was.
   */
  async updateCompose(id: string, input: ComposeInput) {
    await this.getById(id);
    const settings = this.validComposeSettings(input.source, input.path, input.service);
    const fields: Record<string, unknown> = { ...settings };
    if (settings.composeSource === 'panel') {
      const compose = (input.text || '').replace(/\r\n/g, '\n');
      const error = composeError(compose);
      if (error) throw new BadRequestException(error);
      fields.compose = compose;
    }
    await this.model.updateOne({ _id: id }, { $set: fields }).exec();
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
  async saveEnvFile(id: string, input: EnvFileInput) {
    const service = await this.getById(id);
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

    const existing = input.fileId ? service.envFiles.find((f) => f._id.toString() === input.fileId) : null;
    if (input.fileId && !existing) throw new NotFoundException('Env file not found');
    if (service.envFiles.some((f) => f.name === name && f._id.toString() !== input.fileId)) {
      throw new BadRequestException(`There is already an env file named ${name}`);
    }
    if (!existing && service.envFiles.length >= MAX_ENV_FILES) throw new BadRequestException(`At most ${MAX_ENV_FILES} env files`);
    if (!existing && !content.trim()) throw new BadRequestException('Paste the file content');

    const fields: Record<string, unknown> = { name, runtime: !!input.runtime, buildPath, updatedAt: new Date() };
    if (content.trim()) {
      fields.contentEncrypted = encryptSecret(content, this.config.encryptionKey);
      fields.keys = envKeys(content);
    }
    if (existing) {
      const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`envFiles.$.${k}`, v]));
      await this.model.updateOne({ _id: id, 'envFiles._id': existing._id }, { $set: set }).exec();
    } else {
      await this.model.updateOne({ _id: id }, { $push: { envFiles: fields } }).exec();
    }
  }

  async deleteEnvFile(id: string, fileId: string) {
    if (!isValidObjectId(fileId)) throw new NotFoundException('Env file not found');
    await this.model.updateOne({ _id: id }, { $pull: { envFiles: { _id: new Types.ObjectId(fileId) } } }).exec();
  }

  /** One env file with its content, for an admin who confirmed their password. */
  async revealEnvFile(id: string, fileId: string): Promise<{ name: string; content: string; serviceName: string }> {
    const service = await this.getById(id);
    const file = isValidObjectId(fileId) ? service.envFiles.find((f) => f._id.toString() === fileId) : null;
    if (!file) throw new NotFoundException('Env file not found');
    return { name: file.name, content: decryptSecret(file.contentEncrypted, this.config.encryptionKey), serviceName: service.name };
  }

  /** Every env file with its content, for a deployment only. */
  decryptEnvFiles(service: ServiceType): DecryptedEnvFile[] {
    return service.envFiles.map((f) => ({
      name: f.name,
      content: decryptSecret(f.contentEncrypted, this.config.encryptionKey),
      runtime: f.runtime,
      buildPath: f.buildPath,
    }));
  }

  /** Turns the webhook on or off. Returns the secret when one was created. */
  async setWebhook(id: string, input: WebhookInput): Promise<string | null> {
    const service = await this.getById(id);
    const watchPaths = splitList(input.watchPaths).slice(0, 50);
    for (const p of watchPaths) {
      if (!/^[A-Za-z0-9._@+/*!-]+$/.test(p) || p.startsWith('/') || p.split('/').includes('..')) {
        throw new BadRequestException(`"${p}" is not a valid path pattern (e.g. apps/web/** or libs/**)`);
      }
    }
    let secret: string | null = null;
    const set: Record<string, unknown> = { 'webhook.enabled': input.enabled, 'webhook.watchPaths': watchPaths };
    if (input.enabled && !service.webhook?.id) {
      secret = crypto.randomBytes(24).toString('base64url');
      set['webhook.id'] = crypto.randomBytes(16).toString('hex');
      set['webhook.secretEncrypted'] = encryptSecret(secret, this.config.encryptionKey);
    }
    await this.model.updateOne({ _id: id }, { $set: set }).exec();
    return secret;
  }

  /** Scanned nginx sites serving this Service's domains. */
  nginxSites(id: string | Types.ObjectId) {
    return this.connection
      .collection('nginx_sites')
      .find({ serviceId: new Types.ObjectId(id) }, { projection: { content: 0 } })
      .sort({ path: 1 })
      .toArray();
  }

  /** A new secret (and URL) for the webhook; the old ones stop working. */
  async regenerateWebhook(id: string): Promise<string> {
    await this.getById(id);
    const secret = crypto.randomBytes(24).toString('base64url');
    await this.model
      .updateOne(
        { _id: id },
        {
          $set: {
            'webhook.id': crypto.randomBytes(16).toString('hex'),
            'webhook.secretEncrypted': encryptSecret(secret, this.config.encryptionKey),
          },
        },
      )
      .exec();
    return secret;
  }

  webhookSecret(service: ServiceType): string | null {
    return service.webhook?.secretEncrypted ? decryptSecret(service.webhook.secretEncrypted, this.config.encryptionKey) : null;
  }

  /**
   * Runs `git ls-remote` for every repo from the build Server, with each
   * repo's own deploy key, to prove access and that the branch exists.
   */
  async testRepoAccess(id: string): Promise<RepoAccessResult[]> {
    const service = await this.getById(id);
    const server = await this.servers.getById(service.build.serverId);
    const repos = [{ label: 'Main repo', ...service.repo }, ...service.extraRepos.map((r) => ({ label: r.path, ...r }))];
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

  /** Removes the Service and its Deployments. Containers on servers are left running. */
  async delete(id: string) {
    const service = await this.getById(id);
    const active = await this.connection
      .collection('deployments')
      .countDocuments({ serviceId: service._id, status: { $in: ACTIVE_STATUSES } });
    if (active) throw new ConflictException('A deployment of this Service is queued or running; cancel it first');
    await this.connection.collection('deployments').deleteMany({ serviceId: service._id });
    await this.connection.collection('nginx_sites').updateMany({ serviceId: service._id }, { $set: { serviceId: null } });
    await this.model.deleteOne({ _id: service._id }).exec();
  }

  /** After a stop: nothing runs, but the image stays available to redeploy. */
  async clearCurrent(id: Types.ObjectId) {
    await this.model.updateOne({ _id: id }, { $set: { currentDeploymentId: null } }).exec();
  }

  async setCurrent(id: Types.ObjectId, deploymentId: Types.ObjectId, imageTag: string) {
    await this.model.updateOne({ _id: id }, { $set: { currentDeploymentId: deploymentId, currentImageTag: imageTag } }).exec();
  }

  private validName(raw: string): string {
    const name = (raw || '').trim();
    if (!name || name.length > 80) throw new BadRequestException('Name is required (at most 80 characters)');
    return name;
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
