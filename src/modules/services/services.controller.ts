import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from '../projects/projects.service';
import { ServersService } from '../servers/servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { ServicesService } from './services.service';
import { DnsService } from '../dns/dns.service';
import { Deployment, DeploymentDocument } from '../deployments/schemas/deployment.schema';
import { checked, errorText, pageLocals, redirectWithSession, session, setFlash, str, strList } from '../../common/methods/admin-page';
import { repoHost } from '../../common/methods/deploy-validators';
import { Area } from '../../common/decorators/area.decorator';
import { AdminAuthService } from '../admin-auth/services/admin-auth.service';
import { AdminRateLimiterService } from '../admin-auth/services/admin-rate-limiter.service';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';

const ENV_REVEAL_TRIES = 5;

export const SERVICE_TABS = [
  ['overview', 'Overview'],
  ['deployments', 'Deployments'],
  ['logs', 'Logs'],
  ['env', 'Env files'],
  ['repos', 'Repos'],
  ['compose', 'Compose'],
  ['webhook', 'Webhook'],
  ['settings', 'Settings'],
] as const;
type Tab = (typeof SERVICE_TABS)[number][0];

@Controller('admin/services')
@Area('deploy')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ServicesController {
  constructor(
    private readonly services: ServicesService,
    private readonly projects: ProjectsService,
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
    private readonly dns: DnsService,
    @InjectModel(Deployment.name) private readonly deployments: Model<DeploymentDocument>,
    private readonly auth: AdminAuthService,
    private readonly limiter: AdminRateLimiterService,
  ) {}

  private readonly logger = new Logger(ServicesController.name);

  /** The latest Deployment of each Service. */
  private async latestDeployments(serviceIds: unknown[]) {
    if (serviceIds.length === 0) return {};
    const rows = await this.deployments
      .aggregate([
        { $match: { serviceId: { $in: serviceIds } } },
        { $sort: { createdAt: -1 } },
        { $group: { _id: '$serviceId', d: { $first: '$$ROOT' } } },
        { $project: { 'd.log': 0 } },
      ])
      .exec();
    return Object.fromEntries(rows.map((r: any) => [r._id.toString(), r.d]));
  }

  @Get()
  async list(@Req() req: Request, @Res() res: Response, @Query('projectId') projectId?: string) {
    const [all, projects, servers] = await Promise.all([this.services.findAll(), this.projects.findAll(), this.servers.findAll()]);
    const services = projectId ? all.filter((s) => s.projectId.toString() === projectId) : all;
    const latest = await this.latestDeployments(services.map((s) => s._id));
    const groups = projects
      .map((p) => ({ project: p, services: services.filter((s) => s.projectId.toString() === p._id.toString()) }))
      .filter((g) => g.services.length > 0);
    return res.render('admin/services/index', {
      ...pageLocals(req, 'Services', 'services'),
      groups,
      projects,
      projectId: projectId || '',
      latest,
      serversById: Object.fromEntries(servers.map((s) => [s._id.toString(), s])),
      total: all.length,
      hasServers: servers.length > 0,
    });
  }

  @Get('new')
  async newForm(@Req() req: Request, @Res() res: Response, @Query('projectId') projectId?: string) {
    const s = session(req);
    const draft = s?.serviceDraft ?? {};
    if (s?.serviceDraft) delete s.serviceDraft;
    const [projects, servers, keys] = await Promise.all([this.projects.findAll(), this.servers.findAll(), this.keys.findAll()]);
    return res.render('admin/services/new', {
      ...pageLocals(req, 'New Service', 'services'),
      projects,
      buildServers: servers.filter((sv) => sv.roles.includes('build')),
      runServers: servers.filter((sv) => sv.roles.includes('run')),
      keys,
      draft: { projectId: projectId || '', branch: 'main', dockerfile: 'Dockerfile', context: '.', runServerIds: [], composeSource: 'repo', ...draft },
    });
  }

  @Post()
  async create(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const input = {
      projectId: str(body.projectId),
      name: str(body.name),
      slug: str(body.slug),
      repo: { url: str(body.repoUrl), branch: str(body.branch), sshKeyId: str(body.sshKeyId) },
      buildServerId: str(body.buildServerId),
      dockerfile: str(body.dockerfile),
      context: str(body.context),
      runServerIds: strList(body.runServerIds),
      appPort: str(body.appPort),
      containerPort: str(body.containerPort),
      domains: str(body.domains),
      composeSource: str(body.composeSource),
      composePath: str(body.composePath),
      composeService: str(body.composeService),
    };
    try {
      if (input.repo.sshKeyId === 'generate') {
        const key = await this.keys.generate(`${repoHost(input.repo.url) || 'git'} ${input.name || 'deploy'} key`.slice(0, 64).replace(/[^A-Za-z0-9 ._-]/g, '-'));
        input.repo.sshKeyId = key._id.toString();
      }
      const service = await this.services.create(input);
      setFlash(req, { success: 'Service created. Add its deploy key to the repo, then deploy.' });
      return redirectWithSession(req, res, `/admin/services/${service._id}?tab=repos`);
    } catch (err) {
      session(req).serviceDraft = {
        ...body,
        _csrf: undefined,
        runServerIds: input.runServerIds,
        sshKeyId: input.repo.sshKeyId === 'generate' ? '' : input.repo.sshKeyId,
      };
      setFlash(req, { error: errorText(err, 'The Service could not be created.') });
      return redirectWithSession(req, res, `/admin/services/new${input.projectId ? `?projectId=${encodeURIComponent(input.projectId)}` : ''}`);
    }
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Query('tab') tabParam?: string) {
    const service = await this.services.findById(id);
    if (!service) {
      setFlash(req, { error: 'Service not found.' });
      return redirectWithSession(req, res, '/admin/services');
    }
    const tab = (SERVICE_TABS.find((t) => t[0] === tabParam)?.[0] ?? 'overview') as Tab;
    const s = session(req);
    const repoAccess = s?.repoAccess?.serviceId === id ? s.repoAccess.results : null;
    if (s?.repoAccess) delete s.repoAccess;
    const composeDraft = s?.composeDraft?.serviceId === id ? (s.composeDraft.text as string) : null;
    if (s?.composeDraft) delete s.composeDraft;

    const [project, servers, keys, deployments, active] = await Promise.all([
      this.projects.findById(service.projectId.toString()).catch(() => null),
      this.servers.findAll(),
      this.keys.findAll(),
      this.deployments
        .find({ serviceId: service._id })
        .sort({ createdAt: -1 })
        .limit(tab === 'deployments' ? 50 : 6)
        .select('-log')
        .lean()
        .exec(),
      this.deployments.countDocuments({ status: { $in: ['queued', 'building', 'transferring', 'deploying'] } }).exec(),
    ]);
    const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
    const current = service.currentDeploymentId
      ? await this.deployments.findById(service.currentDeploymentId).select('-log').lean().exec()
      : null;
    // Earlier successful builds whose image may still be on the servers
    const rollbackTargets = await this.deployments
      .find({ serviceId: service._id, status: 'succeeded', imageTag: { $ne: null, $nin: [service.currentImageTag] }, trigger: { $ne: 'stop' } })
      .sort({ createdAt: -1 })
      .limit(service.keepImages)
      .select('-log')
      .lean()
      .exec();

    return res.render('admin/services/show', {
      ...pageLocals(req, service.name, 'services'),
      tab,
      tabs: SERVICE_TABS,
      service,
      project,
      servers,
      serversById: Object.fromEntries(servers.map((sv) => [sv._id.toString(), sv])),
      keys,
      keysById: Object.fromEntries(keys.map((k) => [k._id.toString(), k])),
      deployments,
      current,
      rollbackTargets: Array.from(new Map(rollbackTargets.map((d) => [d.imageTag, d])).values()),
      queueBusy: active > 0,
      repoAccess,
      composeText: composeDraft ?? service.compose,
      // What the running deployment uses, when it came from the repo
      deployedCompose: tab === 'compose' && service.currentDeploymentId
        ? ((await this.deployments.findById(service.currentDeploymentId).select('composeFile').lean().exec())?.composeFile ?? null)
        : null,
      webhookUrl: service.webhook?.id ? `${apiBaseUrl}/api/v1/deploy-hooks/${service.webhook.id}` : null,
      nginxSites: tab === 'overview' ? await this.services.nginxSites(service._id) : [],
      domainDns: tab === 'overview' && service.domains.length ? await this.domainDns(service, servers) : null,
    });
  }

  private runServersOf(service: { runServerIds: unknown[] }, servers: { _id: unknown; name: string; host: string }[]) {
    const ids = service.runServerIds.map(String);
    return servers.filter((s) => ids.includes(String(s._id))).map((s) => ({ name: s.name, host: s.host }));
  }

  /** The DNS check of the Service's domains; a failure never breaks the page. */
  private async domainDns(service: Awaited<ReturnType<ServicesService['getById']>>, servers: { _id: unknown; name: string; host: string }[]) {
    return this.dns.serviceDomains(service.domains, this.runServersOf(service, servers)).catch(() => null);
  }

  @Area('network')
  @Post(':id/dns')
  async fixDns(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const service = await this.services.getById(id);
      const domain = str(body.domain).toLowerCase();
      if (!service.domains.includes(domain)) throw new BadRequestException('That domain is not one of this Service\'s domains');
      const done = await this.dns.fixServiceDomain(
        service.name,
        domain,
        str(body.fix),
        this.runServersOf(service, await this.servers.findAll()),
        (session(req)?.adminUser?.name || session(req)?.adminUser?.email || 'admin'),
      );
      return this.back(req, res, id, 'overview', { success: `${done} It can take a few minutes to reach every resolver.` });
    } catch (err) {
      return this.back(req, res, id, 'overview', { error: errorText(err, 'The DNS record could not be changed.') });
    }
  }

  private back(req: Request, res: Response, id: string, tab: Tab, flash: Parameters<typeof setFlash>[1]) {
    setFlash(req, flash);
    return redirectWithSession(req, res, `/admin/services/${id}?tab=${tab}`);
  }

  @Post(':id/settings')
  async saveSettings(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.services.updateSettings(id, {
        name: str(body.name),
        buildServerId: str(body.buildServerId),
        dockerfile: str(body.dockerfile),
        context: str(body.context),
        runServerIds: strList(body.runServerIds),
        domains: str(body.domains),
        appPort: str(body.appPort),
        healthTimeoutSec: str(body.healthTimeoutSec),
        keepImages: str(body.keepImages),
      });
      return this.back(req, res, id, 'settings', { success: 'Settings saved. They apply from the next deployment.' });
    } catch (err) {
      return this.back(req, res, id, 'settings', { error: errorText(err, 'Settings could not be saved.') });
    }
  }

  @Post(':id/repo')
  async saveRepo(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.services.updateRepo(id, { url: str(body.repoUrl), branch: str(body.branch), sshKeyId: str(body.sshKeyId) });
      return this.back(req, res, id, 'repos', { success: 'Main repo saved.' });
    } catch (err) {
      return this.back(req, res, id, 'repos', { error: errorText(err, 'The repo could not be saved.') });
    }
  }

  @Post(':id/extra-repos')
  async addExtraRepo(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.services.addExtraRepo(id, {
        url: str(body.repoUrl),
        branch: str(body.branch),
        sshKeyId: str(body.sshKeyId),
        path: str(body.path),
      });
      return this.back(req, res, id, 'repos', { success: 'Extra repo added.' });
    } catch (err) {
      return this.back(req, res, id, 'repos', { error: errorText(err, 'The repo could not be added.') });
    }
  }

  @Post(':id/extra-repos/:repoId/delete')
  async removeExtraRepo(@Param('id') id: string, @Param('repoId') repoId: string, @Req() req: Request, @Res() res: Response) {
    await this.services.removeExtraRepo(id, repoId).catch(() => undefined);
    return this.back(req, res, id, 'repos', { success: 'Extra repo removed.' });
  }

  @Post(':id/repos/test')
  async testRepos(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const results = await this.services.testRepoAccess(id);
      session(req).repoAccess = { serviceId: id, results };
      const failed = results.filter((r) => !r.ok).length;
      return this.back(req, res, id, 'repos', failed
        ? { warning: `${failed} of ${results.length} repos could not be reached from the build server.` }
        : { success: 'The build server can clone every repo.' });
    } catch (err) {
      return this.back(req, res, id, 'repos', { error: errorText(err, 'The test could not run.') });
    }
  }

  @Post(':id/compose')
  async saveCompose(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.services.updateCompose(id, {
        source: str(body.composeSource),
        path: str(body.composePath),
        service: str(body.composeService),
        text: str(body.compose),
      });
      return this.back(req, res, id, 'compose', {
        success: str(body.composeSource) === 'repo'
          ? 'Saved. The next deployment reads the compose file from the repo.'
          : 'Compose file saved. It applies from the next deployment.',
      });
    } catch (err) {
      session(req).composeDraft = { serviceId: id, text: str(body.compose) };
      return this.back(req, res, id, 'compose', { error: errorText(err, 'The compose file could not be saved.') });
    }
  }

  @Post(':id/env-files')
  async saveEnvFile(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.services.saveEnvFile(id, {
        fileId: str(body.fileId) || undefined,
        name: str(body.name),
        content: str(body.content),
        runtime: checked(body.runtime),
        buildPath: str(body.buildPath),
      });
      return this.back(req, res, id, 'env', { success: 'Env file saved. It applies from the next deployment.' });
    } catch (err) {
      return this.back(req, res, id, 'env', { error: errorText(err, 'The env file could not be saved.') });
    }
  }

  /**
   * An env file's values, after the admin types their password again (every
   * time). JSON for env-reveal.js; never cached. Who looked at which file is
   * logged, never the values.
   */
  @Post(':id/env-files/:fileId/reveal')
  async revealEnvFile(@Param('id') id: string, @Param('fileId') fileId: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    res.set('Cache-Control', 'no-store');
    const me = (req as any).currentUser as CurrentUser;
    if (await this.limiter.isOver('env-reveal', me.id, ENV_REVEAL_TRIES)) {
      return res.status(429).json({ message: 'Too many wrong passwords. Try again in 15 minutes.' });
    }
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password || !(await this.auth.checkPassword(me.id, password))) {
      await this.limiter.hit('env-reveal', me.id, ENV_REVEAL_TRIES, 15 * 60);
      return res.status(400).json({ message: 'Wrong password' });
    }
    try {
      const file = await this.services.revealEnvFile(id, fileId);
      this.logger.log(`Env file ${file.name} of Service ${id} shown to user ${me.id}`);
      return res.status(200).json({ name: file.name, content: file.content });
    } catch (err) {
      if (err instanceof NotFoundException) return res.status(404).json({ message: 'Env file not found' });
      return res.status(500).json({ message: 'The env file could not be decrypted. Paste it again to replace it.' });
    }
  }

  @Post(':id/env-files/:fileId/delete')
  async deleteEnvFile(@Param('id') id: string, @Param('fileId') fileId: string, @Req() req: Request, @Res() res: Response) {
    await this.services.deleteEnvFile(id, fileId).catch(() => undefined);
    return this.back(req, res, id, 'env', { success: 'Env file deleted. Servers keep the old copy until the next deployment.' });
  }

  @Post(':id/webhook')
  async saveWebhook(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const secret = await this.services.setWebhook(id, { enabled: checked(body.enabled), watchPaths: str(body.watchPaths) });
      return this.back(req, res, id, 'webhook', secret
        ? { success: 'Webhook turned on. Copy the secret now; it is not shown again.', webhookSecret: secret }
        : { success: 'Webhook saved.' });
    } catch (err) {
      return this.back(req, res, id, 'webhook', { error: errorText(err, 'The webhook could not be saved.') });
    }
  }

  @Post(':id/webhook/regenerate')
  async regenerateWebhook(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const secret = await this.services.regenerateWebhook(id);
    return this.back(req, res, id, 'webhook', {
      success: 'New URL and secret created; the old ones no longer work. Update the hook in your git host.',
      webhookSecret: secret,
    });
  }

  @Post(':id/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const service = await this.services.getById(id);
      await this.services.delete(id);
      setFlash(req, { success: `Service "${service.name}" deleted. Its containers were left running; stop them first if needed.` });
      return redirectWithSession(req, res, `/admin/projects/${service.projectId}#services`);
    } catch (err) {
      return this.back(req, res, id, 'settings', { error: errorText(err, 'The Service could not be deleted.') });
    }
  }
}
