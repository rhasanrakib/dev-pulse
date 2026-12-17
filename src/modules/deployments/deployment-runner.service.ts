import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { ProjectsService } from '../projects/projects.service';
import { ServicesService } from '../services/services.service';
import { ServersService } from '../servers/servers.service';
import { SshService } from '../ssh/ssh.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DeploymentLogService } from './deployment-log.service';
import { DeploymentsService } from './deployments.service';
import { Deployment, DeploymentDocument, type DeploymentStatus, type StepStatus } from './schemas/deployment.schema';
import { gitCloneCommand, parseCloneOutput } from '../services/git-remote';
import { containersReady, parseComposePs, remote } from './remote-commands';
import { writeFileCmd } from '../../common/methods/shell-quote';
import { deployDirCommand, deployDirFix } from '../../common/methods/deploy-dir';
import { envValues, LogMasker } from '../../common/methods/log-masker';
import { isImageTag } from '../../common/methods/deploy-validators';
import { BUILD_COMPOSE_NAME, composeDir, parseReadCompose, planRepoCompose, type RepoComposePlan } from '../../common/methods/repo-compose';
import { LineBuffer } from './line-buffer';
import type { ServiceType } from '../services/interfaces/service-type.interface';
import type { DecryptedEnvFile } from '../services/interfaces/decrypted-env-file.interface';
import type { ExecResult } from '../ssh/interfaces/ssh.interface';

type ServerDoc = NonNullable<Awaited<ReturnType<ServersService['findById']>>>;

/** A step failed; the message is shown as the deployment's error. */
class StepError extends Error {}
/** The admin cancelled the deployment. */
class CancelledError extends Error {}

const HEALTH_POLL_MS = 2000;

interface RunContext {
  id: string;
  deployment: Deployment & { _id: Types.ObjectId };
  service: ServiceType;
  projectSlug: string;
  projectName: string;
  buildServer: ServerDoc | null;
  targets: ServerDoc[];
  envFiles: DecryptedEnvFile[];
  masker: LogMasker;
  signal: AbortSignal;
  imageTag: string | null;
  workspace: string | null;
  /** The compose.yaml made from the repo's file (repo mode), or null. */
  composeFile: string | null;
}

/**
 * Runs one Deployment: clone and build on the build Server, copy the image to
 * each run Server, then `docker compose up` there and wait for the containers
 * to be up. Every line it logs is masked. Never throws: the outcome is written
 * to the Deployment.
 */
@Injectable()
export class DeploymentRunner {
  private readonly logger = new Logger(DeploymentRunner.name);

  constructor(
    @InjectModel(Deployment.name) private readonly model: Model<DeploymentDocument>,
    private readonly config: AppConfigService,
    private readonly projects: ProjectsService,
    private readonly services: ServicesService,
    private readonly servers: ServersService,
    private readonly ssh: SshService,
    private readonly keys: SshKeysService,
    private readonly logs: DeploymentLogService,
    private readonly deployments: DeploymentsService,
    private readonly notifications: NotificationsService,
  ) {}

  async run(id: string, signal: AbortSignal): Promise<void> {
    const deployment = await this.model.findById(id).lean().exec();
    if (!deployment || deployment.status !== 'queued') return; // cancelled while waiting
    const service = await this.services.findById(deployment.serviceId);
    if (!service) {
      await this.deployments.finish(id, 'failed', 'The Service was deleted');
      return;
    }
    const project = await this.projects.findById(service.projectId.toString()).catch(() => null);
    if (!project) {
      await this.deployments.finish(id, 'failed', 'The Project was deleted');
      return;
    }

    await this.logs.begin(id);
    await this.model
      .updateOne({ _id: id, status: 'queued' }, { $set: { status: this.firstStatus(deployment), startedAt: new Date() } })
      .exec();

    let outcome: 'succeeded' | 'failed' | 'cancelled' = 'failed';
    let error: string | null = null;
    let ctx: RunContext | null = null;
    try {
      const envFiles = this.services.decryptEnvFiles(service);
      const secrets = envFiles.flatMap((f) => envValues(f.content));
      const webhookSecret = this.services.webhookSecret(service);
      if (webhookSecret) secrets.push(webhookSecret);
      const targets = await Promise.all(deployment.targets.map((t) => this.servers.findById(t.serverId)));
      ctx = {
        id,
        deployment,
        service,
        projectSlug: project.slug,
        projectName: project.name,
        buildServer: deployment.skipBuild ? null : await this.servers.findById(service.build.serverId),
        targets: targets.filter((t): t is ServerDoc => !!t),
        envFiles,
        masker: new LogMasker(secrets),
        signal,
        imageTag: deployment.imageTag,
        workspace: null,
        composeFile: deployment.composeFile ?? null,
      };
      if (ctx.targets.length !== deployment.targets.length) throw new StepError('A run server was deleted');
      if (!deployment.skipBuild && !ctx.buildServer) throw new StepError('The build server was deleted');

      this.say(ctx, `Deployment ${id} of ${service.name} (${this.describe(deployment)}) by ${deployment.triggeredBy}`);
      if (deployment.trigger === 'stop') {
        await this.step(ctx, 'stop', 'deploying', () => this.stopTargets(ctx!));
      } else {
        if (!deployment.skipBuild) {
          await this.step(ctx, 'clone', 'building', () => this.clone(ctx!));
          await this.step(ctx, 'build', 'building', () => this.build(ctx!));
        }
        await this.step(ctx, 'transfer', 'transferring', () => this.transfer(ctx!));
        await this.step(ctx, 'deploy', 'deploying', () => this.deployTargets(ctx!));
        await this.step(ctx, 'cleanup', 'deploying', () => this.cleanup(ctx!));
      }
      outcome = 'succeeded';
      this.say(ctx, deployment.trigger === 'stop' ? 'Stopped.' : `Deployed ${ctx.imageTag}.`);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) {
        outcome = 'cancelled';
        error = 'Cancelled by an admin';
      } else {
        error = err instanceof StepError ? err.message : `Unexpected error: ${(err as Error).message}`;
        if (!(err instanceof StepError)) this.logger.error(`Deployment ${id} crashed: ${(err as Error).stack}`);
      }
      if (ctx) this.say(ctx, `✗ ${error}`);
    } finally {
      if (ctx?.workspace && ctx.buildServer) await this.removeWorkspace(ctx);
    }

    error = error ? (ctx ? ctx.masker.mask(error) : error) : null;
    await this.logs.end(id);
    await this.deployments.finish(id, outcome, error);
    if (outcome === 'succeeded') {
      if (deployment.trigger === 'stop') await this.services.clearCurrent(service._id);
      else if (ctx?.imageTag) await this.services.setCurrent(service._id, deployment._id, ctx.imageTag);
    }
    const fresh = await this.services.findById(service._id);
    await this.deployments.prune(service._id, fresh?.currentDeploymentId ?? null).catch(() => undefined);
    await this.notify(project._id.toString(), service, deployment, outcome, error, ctx?.imageTag ?? null);
  }

  private firstStatus(d: Deployment): DeploymentStatus {
    if (d.trigger === 'stop') return 'deploying';
    return d.skipBuild ? 'transferring' : 'building';
  }

  private describe(d: Deployment): string {
    switch (d.trigger) {
      case 'webhook':
        return `push to ${d.branch}${d.commit?.sha ? ` @ ${d.commit.sha.slice(0, 7)}` : ''}`;
      case 'manual':
        return `latest ${d.branch}`;
      case 'redeploy':
        return `redeploy ${d.imageTag}`;
      case 'rollback':
        return `rollback to ${d.imageTag}`;
      case 'stop':
        return 'stop';
    }
  }

  // ---- logging and step bookkeeping ---------------------------------------

  private say(ctx: RunContext, text: string) {
    this.logs.line(ctx.id, ctx.masker.mask(`[devpulse] ${text}`));
  }

  private async setStep(id: string, key: string, status: StepStatus) {
    const now = new Date();
    await this.model
      .updateOne(
        { _id: id },
        {
          $set: {
            'steps.$[s].status': status,
            ...(status === 'running' ? { 'steps.$[s].startedAt': now } : { 'steps.$[s].endedAt': now }),
          },
        },
        { arrayFilters: [{ 's.key': key }] },
      )
      .exec();
  }

  private async setTarget(id: string, serverId: Types.ObjectId, status: StepStatus, error: string | null = null) {
    await this.model
      .updateOne(
        { _id: id },
        { $set: { 'targets.$[t].status': status, 'targets.$[t].error': error } },
        { arrayFilters: [{ 't.serverId': serverId }] },
      )
      .exec();
  }

  private async step(ctx: RunContext, key: string, status: DeploymentStatus, fn: () => Promise<void>) {
    await this.checkCancelled(ctx);
    await this.model.updateOne({ _id: ctx.id }, { $set: { status } }).exec();
    await this.setStep(ctx.id, key, 'running');
    try {
      await fn();
      await this.setStep(ctx.id, key, 'succeeded');
    } catch (err) {
      await this.setStep(ctx.id, key, err instanceof CancelledError || ctx.signal.aborted ? 'cancelled' : 'failed');
      throw err;
    }
  }

  private async checkCancelled(ctx: RunContext) {
    if (ctx.signal.aborted) throw new CancelledError();
  }

  /** Runs a command on a Server, streaming masked output into the log. */
  private async sh(
    ctx: RunContext,
    server: ServerDoc,
    label: string,
    command: string,
    opts: { stdin?: string; pty?: boolean; quiet?: boolean; allowFail?: boolean; timeoutMs?: number } = {},
  ): Promise<ExecResult> {
    await this.checkCancelled(ctx);
    if (!opts.quiet) this.say(ctx, `${server.name}: ${label}`);
    const buffer = new LineBuffer((line) => this.logs.write(ctx.id, ctx.masker.mask(line)));
    let result: ExecResult;
    try {
      result = await this.servers.exec(server, command, {
        stdin: opts.stdin,
        pty: opts.pty,
        signal: ctx.signal,
        timeoutMs: opts.timeoutMs ?? this.config.deployStepTimeoutMs,
        onData: opts.quiet ? undefined : (chunk) => buffer.push(chunk),
      });
    } catch (err) {
      throw new StepError(`${server.name}: ${(err as Error).message}`);
    } finally {
      buffer.flush();
    }
    if (result.aborted) throw new CancelledError();
    if (result.timedOut) throw new StepError(`${label} on ${server.name} timed out`);
    if (result.code !== 0 && !opts.allowFail) {
      const tail = (result.stderr || result.stdout).trim().split('\n').slice(-1)[0] ?? '';
      throw new StepError(`${label} on ${server.name} failed (exit ${result.code ?? 'none'})${tail ? `: ${ctx.masker.mask(tail).slice(0, 300)}` : ''}`);
    }
    return result;
  }

  // ---- steps --------------------------------------------------------------

  private async clone(ctx: RunContext) {
    const server = ctx.buildServer!;
    const made = await this.sh(ctx, server, 'create workspace', remote.mktemp(), { quiet: true });
    const workspace = made.stdout.trim();
    if (!/^\/[A-Za-z0-9._/-]*devpulse-build-[A-Za-z0-9]+$/.test(workspace)) throw new StepError(`Unexpected workspace path "${workspace}"`);
    ctx.workspace = workspace;
    this.say(ctx, `${server.name}: workspace ${workspace}`);
    const src = `${workspace}/src`;
    const { repo } = ctx.service;
    const requested = ctx.deployment.commit?.sha ?? null;

    const cloned = await this.sh(
      ctx,
      server,
      `clone ${repo.url} (${repo.branch}${requested ? ` @ ${requested.slice(0, 7)}` : ''})`,
      gitCloneCommand(repo.url, repo.branch, src, requested),
      { stdin: await this.keys.privateKey(repo.sshKeyId) },
    );
    const commit = parseCloneOutput(cloned.stdout);
    if (!commit.sha) throw new StepError('Could not read the cloned commit');
    await this.model.updateOne({ _id: ctx.id }, { $set: { commit } }).exec();
    ctx.deployment.commit = commit;

    for (const extra of ctx.service.extraRepos) {
      await this.sh(ctx, server, `clone ${extra.url} (${extra.branch}) into ${extra.path}`, gitCloneCommand(extra.url, extra.branch, `${src}/${extra.path}`, null), {
        stdin: await this.keys.privateKey(extra.sshKeyId),
      });
    }

    for (const file of ctx.envFiles.filter((f) => f.buildPath)) {
      await this.sh(ctx, server, `write ${file.name} to ${file.buildPath}`, writeFileCmd(`${src}/${file.buildPath}`, '600', false), {
        stdin: file.content,
      });
    }
  }

  private async build(ctx: RunContext) {
    const server = ctx.buildServer!;
    const sha = ctx.deployment.commit.sha!;
    const tag = `devpulse/${ctx.projectSlug}-${ctx.service.slug}:${sha.slice(0, 7)}-${ctx.id.slice(-6)}`;
    if (!isImageTag(tag)) throw new StepError(`"${tag}" is not a valid image name`);
    const src = `${ctx.workspace}/src`;
    const labels = {
      'devpulse.service': ctx.service._id.toString(),
      'devpulse.deployment': ctx.id,
      'devpulse.commit': sha,
    };

    if (ctx.service.composeSource === 'repo') {
      const { file, plan } = await this.readRepoCompose(ctx, server, src, tag, labels);
      if (plan.buildFile) {
        await this.composeBuild(ctx, server, src, file, plan, tag);
      } else {
        this.say(ctx, `"${plan.app}" has no build: section, so the Dockerfile setting (${ctx.service.build.dockerfile}) builds it`);
        await this.dockerBuild(ctx, server, src, tag, labels);
      }
      ctx.composeFile = plan.runFile;
      await this.model.updateOne({ _id: ctx.id }, { $set: { composeFile: plan.runFile } }).exec();
    } else {
      await this.dockerBuild(ctx, server, src, tag, labels);
    }
    ctx.imageTag = tag;
    await this.model.updateOne({ _id: ctx.id }, { $set: { imageTag: tag } }).exec();
  }

  /** `docker build` with the Service's Dockerfile and context settings. */
  private async dockerBuild(ctx: RunContext, server: ServerDoc, src: string, tag: string, labels: Record<string, string>) {
    const context = ctx.service.build.context === '.' ? src : `${src}/${ctx.service.build.context}`;
    await this.sh(
      ctx,
      server,
      `docker build ${ctx.service.build.dockerfile} → ${tag}`,
      remote.build(server.useSudo, `${src}/${ctx.service.build.dockerfile}`, context, tag, labels),
      { pty: true },
    );
  }

  /** Reads the repo's compose file from the checkout and plans the build and run files. */
  private async readRepoCompose(ctx: RunContext, server: ServerDoc, src: string, tag: string, labels: Record<string, string>) {
    const path = ctx.service.composePath || '';
    const read = await this.sh(ctx, server, `read ${path || 'the compose file'}`, remote.readCompose(src, path), { quiet: true });
    const found = parseReadCompose(read.stdout);
    if (!found) throw new StepError('Could not read the compose file from the repo');
    let plan: RepoComposePlan;
    try {
      plan = planRepoCompose(found.text, { file: found.file, service: ctx.service.composeService || null, imageTag: tag, labels });
    } catch (err) {
      throw new StepError((err as Error).message);
    }
    this.say(
      ctx,
      `Using ${found.file} from the repo: "${plan.app}" runs the built image${plan.sharing.length ? `, and so ${plan.sharing.length === 1 ? 'does' : 'do'} ${plan.sharing.join(', ')}` : ''}`,
    );
    if (plan.dropped.length) {
      this.say(ctx, `Leaving out ${plan.dropped.join(', ')}: ${plan.dropped.length === 1 ? 'it builds an image' : 'they build images'} of ${plan.dropped.length === 1 ? 'its' : 'their'} own (deploy ${plan.dropped.length === 1 ? 'it' : 'each'} as a separate Service)`);
    }
    return { file: found.file, plan };
  }

  /**
   * `docker compose build <app>` next to the repo's compose file, so build
   * targets, args and `.env` interpolation work as they do locally. The
   * runtime env files are written there first: Compose reads `.env` for
   * ${VARIABLES} and needs every env_file to exist.
   */
  private async composeBuild(ctx: RunContext, server: ServerDoc, src: string, file: string, plan: RepoComposePlan, tag: string) {
    const rel = composeDir(file);
    const dir = rel === '.' ? src : `${src}/${rel}`;
    for (const env of ctx.envFiles.filter((f) => f.runtime)) {
      await this.sh(ctx, server, `write ${env.name} next to ${file}`, writeFileCmd(`${dir}/${env.name}`, '600', false), { stdin: env.content });
    }
    const buildFile = `${dir}/${BUILD_COMPOSE_NAME}`;
    await this.sh(ctx, server, 'write the build copy of the compose file', writeFileCmd(buildFile, '600', false), { stdin: plan.buildFile!, quiet: true });
    await this.sh(
      ctx,
      server,
      `docker compose build ${plan.app} → ${tag}`,
      remote.composeBuild(server.useSudo, dir, buildFile, this.composeProject(ctx), plan.app),
      { pty: true },
    );
    if (!(await this.hasImageOn(ctx, server, tag))) {
      throw new StepError(`docker compose build did not make ${tag}`);
    }
  }

  private async hasImage(ctx: RunContext, server: ServerDoc): Promise<boolean> {
    return this.hasImageOn(ctx, server, ctx.imageTag!);
  }

  private async hasImageOn(ctx: RunContext, server: ServerDoc, tag: string): Promise<boolean> {
    const r = await this.sh(ctx, server, 'check image', remote.imageExists(server.useSudo, tag), { quiet: true, allowFail: true });
    return r.code === 0;
  }

  /** Copies the image to every run Server that lacks it. */
  private async transfer(ctx: RunContext) {
    const tag = ctx.imageTag;
    if (!tag || !isImageTag(tag)) throw new StepError('There is no image to deploy');
    const missing: ServerDoc[] = [];
    for (const target of ctx.targets) {
      if (await this.hasImage(ctx, target)) this.say(ctx, `${target.name}: already has ${tag}`);
      else missing.push(target);
    }
    if (missing.length === 0) return;

    // The build server for a fresh build; any server that still has it for a rollback
    let source: ServerDoc | null = ctx.buildServer;
    if (!source) {
      const candidates = [await this.servers.findById(ctx.service.build.serverId), ...ctx.targets.filter((t) => !missing.includes(t))];
      for (const c of candidates) {
        if (c && c.hostKey && (await this.hasImage(ctx, c))) {
          source = c;
          break;
        }
      }
      if (!source) throw new StepError(`${tag} is no longer on any server (older images are removed); deploy the commit instead`);
    }

    for (const target of missing) {
      await this.checkCancelled(ctx);
      this.say(ctx, `${source.name} → ${target.name}: copying ${tag}`);
      const started = Date.now();
      let lastReport = started;
      const result = await this.ssh
        .pipe(await this.servers.target(source), remote.save(source.useSudo, tag), await this.servers.target(target), remote.load(target.useSudo), {
          signal: ctx.signal,
          timeoutMs: this.config.deployStepTimeoutMs,
          onProgress: (bytes) => {
            if (Date.now() - lastReport > 5000) {
              lastReport = Date.now();
              this.say(ctx, `  ${(bytes / 1048576).toFixed(1)} MB sent`);
            }
          },
        })
        .catch((err: Error) => {
          throw new StepError(`Copying the image to ${target.name} failed: ${err.message}`);
        });
      if (result.src.aborted || ctx.signal.aborted) throw new CancelledError();
      if (result.src.timedOut) throw new StepError(`Copying the image to ${target.name} timed out`);
      if (result.dst.stdout) this.logs.write(ctx.id, ctx.masker.mask(result.dst.stdout));
      if (!(await this.hasImage(ctx, target))) {
        const why = (result.src.stderr || result.dst.stderr).trim().split('\n').pop() ?? '';
        throw new StepError(`${target.name} did not receive the image${why ? `: ${why.slice(0, 300)}` : ''}`);
      }
      this.say(ctx, `  ${(result.bytes / 1048576).toFixed(1)} MB in ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }

  private composeProject(ctx: RunContext) {
    return `devpulse-${ctx.projectSlug}-${ctx.service.slug}`;
  }

  private serviceDir(ctx: RunContext, server: ServerDoc) {
    return `${server.deployRoot}/${ctx.projectSlug}/${ctx.service.slug}`;
  }

  /**
   * The compose.yaml to run: in repo mode, the one made from the repo's file
   * for this image; otherwise (or for an image built before the switch to
   * repo mode) the file written in Dev Pulse.
   */
  private composeFor(ctx: RunContext): string {
    if (ctx.service.composeSource !== 'repo') return ctx.service.compose;
    if (ctx.composeFile) {
      if (ctx.deployment.skipBuild) this.say(ctx, 'Using the compose file that came with this image');
      return ctx.composeFile;
    }
    this.say(ctx, 'This image was built before the Service read its compose file from the repo; using the file written in Dev Pulse');
    return ctx.service.compose;
  }

  /** Writes compose and env files, starts the containers, waits until they are up. */
  private async deployTargets(ctx: RunContext) {
    const tag = ctx.imageTag!;
    const project = this.composeProject(ctx);
    const composeText = this.composeFor(ctx);
    let failure: string | null = null;
    for (const target of ctx.targets) {
      if (failure) {
        await this.setTarget(ctx.id, target._id, 'skipped');
        continue;
      }
      await this.setTarget(ctx.id, target._id, 'running');
      const dir = this.serviceDir(ctx, target);
      try {
        const ready = await this.sh(ctx, target, `prepare ${dir}`, deployDirCommand(dir, target.useSudo), { quiet: true, allowFail: true, timeoutMs: 30_000 });
        if (ready.code !== 0) throw new StepError(`${target.name}: ${deployDirFix(target.username, target.deployRoot, target.useSudo)}`);
        await this.sh(ctx, target, `write ${dir}/compose.yaml`, writeFileCmd(`${dir}/compose.yaml`, '600', target.useSudo), { stdin: composeText });
        for (const file of ctx.envFiles.filter((f) => f.runtime)) {
          await this.sh(ctx, target, `write ${dir}/${file.name}`, writeFileCmd(`${dir}/${file.name}`, '600', target.useSudo), { stdin: file.content });
        }
        await this.sh(ctx, target, 'docker compose config', remote.composeConfig(target.useSudo, tag, project, dir));
        await this.sh(ctx, target, 'docker compose up', remote.composeUp(target.useSudo, tag, project, dir), { pty: true });
        await this.waitHealthy(ctx, target, tag, project, dir);
        await this.setTarget(ctx.id, target._id, 'succeeded');
      } catch (err) {
        if (err instanceof CancelledError || ctx.signal.aborted) {
          await this.setTarget(ctx.id, target._id, 'cancelled');
          throw err;
        }
        failure = (err as Error).message;
        await this.setTarget(ctx.id, target._id, 'failed', ctx.masker.mask(failure).slice(0, 500));
      }
    }
    if (failure) throw new StepError(failure);
  }

  private async waitHealthy(ctx: RunContext, target: ServerDoc, tag: string, project: string, dir: string) {
    const deadline = Date.now() + ctx.service.healthTimeoutSec * 1000;
    let last = '';
    let failedPolls = 0;
    this.say(ctx, `${target.name}: waiting up to ${ctx.service.healthTimeoutSec}s for the containers`);
    for (;;) {
      const r = await this.sh(ctx, target, 'docker compose ps', remote.composePs(target.useSudo, tag, project, dir), { quiet: true, allowFail: true, timeoutMs: 30_000 });
      const state = containersReady(parseComposePs(r.stdout));
      if (state.summary !== last) {
        this.say(ctx, `  ${state.summary}`);
        last = state.summary;
      }
      if (state.ready) return;
      failedPolls = state.failed ? failedPolls + 1 : 0;
      // A container that exited with an error or is unhealthy three polls in a row won't recover
      if (failedPolls >= 3 || Date.now() > deadline) {
        this.say(ctx, `${target.name}: last container logs`);
        await this.sh(ctx, target, 'docker compose logs', remote.composeLogs(target.useSudo, tag, project, dir, 40, false), { quiet: true, allowFail: true, timeoutMs: 30_000 })
          .then((logs) => this.logs.write(ctx.id, ctx.masker.mask(`${logs.stdout}${logs.stderr}`)))
          .catch(() => undefined);
        throw new StepError(
          failedPolls >= 3
            ? `${target.name}: containers failed (${state.summary})`
            : `${target.name}: containers not up after ${ctx.service.healthTimeoutSec}s (${state.summary})`,
        );
      }
      await this.sleep(ctx, HEALTH_POLL_MS);
    }
  }

  private async sleep(ctx: RunContext, ms: number) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      ctx.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
    await this.checkCancelled(ctx);
  }

  /** Removes this Service's oldest images on every server (failures are only logged). */
  private async cleanup(ctx: RunContext) {
    const repository = `devpulse/${ctx.projectSlug}-${ctx.service.slug}`;
    const servers = new Map<string, ServerDoc>();
    for (const s of [ctx.buildServer, ...ctx.targets]) if (s) servers.set(s._id.toString(), s);
    for (const server of servers.values()) {
      try {
        const r = await this.sh(ctx, server, 'list images', remote.listImages(server.useSudo, repository), { quiet: true, allowFail: true, timeoutMs: 30_000 });
        const tags = r.stdout.split('\n').map((t) => t.trim()).filter((t) => isImageTag(t));
        const keep = new Set([ctx.imageTag, ...tags.slice(0, ctx.service.keepImages)]);
        const old = tags.filter((t) => !keep.has(t));
        if (old.length) {
          await this.sh(ctx, server, `remove ${old.length} old ${old.length === 1 ? 'image' : 'images'}`, remote.removeImages(server.useSudo, old), { allowFail: true, timeoutMs: 120_000 });
        }
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        this.say(ctx, `${server.name}: could not remove old images (${(err as Error).message})`);
      }
    }
  }

  private async removeWorkspace(ctx: RunContext) {
    try {
      await this.servers.exec(ctx.buildServer!, remote.removeDir(ctx.workspace!), { timeoutMs: 120_000 });
      this.say(ctx, `${ctx.buildServer!.name}: removed workspace`);
    } catch (err) {
      this.say(ctx, `${ctx.buildServer!.name}: could not remove ${ctx.workspace} (${(err as Error).message})`);
    }
  }

  private async stopTargets(ctx: RunContext) {
    const project = this.composeProject(ctx);
    const image = ctx.imageTag && isImageTag(ctx.imageTag) ? ctx.imageTag : 'devpulse/none:none';
    let failure: string | null = null;
    for (const target of ctx.targets) {
      await this.setTarget(ctx.id, target._id, 'running');
      try {
        await this.sh(ctx, target, 'docker compose down', remote.composeDown(target.useSudo, image, project, this.serviceDir(ctx, target)), { pty: true });
        await this.setTarget(ctx.id, target._id, 'succeeded');
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        failure = failure ?? (err as Error).message;
        await this.setTarget(ctx.id, target._id, 'failed', (err as Error).message.slice(0, 500));
      }
    }
    if (failure) throw new StepError(failure);
  }

  /** Sends deploy.succeeded / deploy.failed through the Project's Routes. */
  private async notify(projectId: string, service: ServiceType, d: Deployment, outcome: string, error: string | null, imageTag: string | null) {
    if (outcome === 'cancelled') return;
    try {
      const auth = await this.projects.findByIdCached(projectId);
      if (!auth) return;
      const ok = outcome === 'succeeded';
      const what = d.trigger === 'stop' ? 'stopped' : 'deployed';
      await this.notifications.accept(auth, {
        type: ok ? 'deploy.succeeded' : 'deploy.failed',
        title: ok ? `${service.name} ${what}` : `${service.name} ${d.trigger === 'stop' ? 'stop' : 'deployment'} failed`,
        message: ok
          ? `${d.commit?.sha ? `${d.commit.sha.slice(0, 7)} ${d.commit.message ?? ''}`.trim() : imageTag ?? ''} on ${d.targets.map((t) => t.serverName).join(', ')}`
          : (error ?? 'Failed').slice(0, 1000),
        priority: ok ? 'normal' : 'high',
        metadata: {
          service: service.slug,
          branch: d.branch,
          trigger: d.trigger,
          by: d.triggeredBy,
          ...(d.commit?.sha ? { commit: d.commit.sha.slice(0, 12) } : {}),
        },
      });
    } catch (err) {
      this.logger.warn(`Could not send the deployment notification: ${(err as Error).message}`);
    }
  }
}
