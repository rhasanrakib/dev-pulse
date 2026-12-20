import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from './projects.service';
import { ProjectAppsService } from './project-apps.service';
import { ProjectAppPageService } from './project-app-page.service';
import type { ProjectTab } from './interfaces/project-app-page.interface';
import { ServersService } from '../servers/servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { DnsService } from '../dns/dns.service';
import { checked, errorText, pageLocals, redirectWithSession, session, setFlash, str, strList } from '../../common/methods/admin-page';
import { repoHost } from '../../common/methods/deploy-validators';
import { SecretDecryptError } from '../../common/methods/crypto.util';
import { Area } from '../../common/decorators/area.decorator';
import { AdminAuthService } from '../admin-auth/services/admin-auth.service';
import { AdminRateLimiterService } from '../admin-auth/services/admin-rate-limiter.service';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';

const ENV_REVEAL_TRIES = 5;

/**
 * A Project's app: setting up deployment and changing its repos, compose
 * file, env files, webhook and settings. Deploy, stop and container logs are
 * in the deployments module. Everything here is in the `deploy` area.
 */
@Controller('projects')
@Area('deploy')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ProjectAppController {
  constructor(
    private readonly apps: ProjectAppsService,
    private readonly page: ProjectAppPageService,
    private readonly projects: ProjectsService,
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
    private readonly dns: DnsService,
    private readonly auth: AdminAuthService,
    private readonly limiter: AdminRateLimiterService,
  ) {}

  private readonly logger = new Logger(ProjectAppController.name);

  @Get(':id/app/new')
  async newForm(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const project = await this.projects.findById(id).catch(() => null);
    if (!project) {
      setFlash(req, { error: 'Project not found.' });
      return redirectWithSession(req, res, '/projects');
    }
    if (project.app) return redirectWithSession(req, res, `/projects/${id}?tab=app`);
    const s = session(req);
    const draft = s?.appDraft?.projectId === id ? s.appDraft : {};
    if (s?.appDraft) delete s.appDraft;
    const [servers, keys] = await Promise.all([this.servers.findAll(), this.keys.findAll()]);
    return res.render('admin/projects/app-new', {
      ...pageLocals(req, `Set up deployment: ${project.name}`, 'projects'),
      project,
      buildServers: servers.filter((sv) => sv.roles.includes('build')),
      runServers: servers.filter((sv) => sv.roles.includes('run')),
      keys,
      draft: { branch: 'main', dockerfile: 'Dockerfile', context: '.', runServerIds: [], composeSource: 'repo', ...draft },
    });
  }

  @Post(':id/app')
  async create(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const input = {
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
      const project = await this.projects.findById(id).catch(() => null);
      if (!project) throw new NotFoundException('Project not found');
      if (input.repo.sshKeyId === 'generate') {
        const key = await this.keys.generate(`${repoHost(input.repo.url) || 'git'} ${project.name} key`.slice(0, 64).replace(/[^A-Za-z0-9 ._-]/g, '-'));
        input.repo.sshKeyId = key._id.toString();
      }
      await this.apps.create(id, input);
      setFlash(req, { success: 'Deployment set up. Add its deploy key to the repo, then deploy.' });
      return redirectWithSession(req, res, `/projects/${id}?tab=repos`);
    } catch (err) {
      session(req).appDraft = {
        ...body,
        _csrf: undefined,
        projectId: id,
        runServerIds: input.runServerIds,
        sshKeyId: input.repo.sshKeyId === 'generate' ? '' : input.repo.sshKeyId,
      };
      setFlash(req, { error: errorText(err, 'Deployment could not be set up.') });
      return redirectWithSession(req, res, `/projects/${id}/app/new`);
    }
  }

  @Area('network')
  @Post(':id/app/dns')
  async fixDns(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const app = await this.apps.getById(id);
      const domain = str(body.domain).toLowerCase();
      if (!app.domains.includes(domain)) throw new BadRequestException('That domain is not one of this Project\'s domains');
      const done = await this.dns.fixServiceDomain(
        app.name,
        domain,
        str(body.fix),
        this.page.runServersOf(app, await this.servers.findAll()),
        (session(req)?.adminUser?.name || session(req)?.adminUser?.email || 'admin'),
      );
      return this.back(req, res, id, 'app', { success: `${done} It can take a few minutes to reach every resolver.` });
    } catch (err) {
      return this.back(req, res, id, 'app', { error: errorText(err, 'The DNS record could not be changed.') });
    }
  }

  private back(req: Request, res: Response, id: string, tab: ProjectTab, flash: Parameters<typeof setFlash>[1]) {
    setFlash(req, flash);
    return redirectWithSession(req, res, `/projects/${id}?tab=${tab}`);
  }

  @Post(':id/app/settings')
  async saveSettings(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.apps.updateSettings(id, {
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

  @Post(':id/app/repo')
  async saveRepo(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.apps.updateRepo(id, { url: str(body.repoUrl), branch: str(body.branch), sshKeyId: str(body.sshKeyId) });
      return this.back(req, res, id, 'repos', { success: 'Main repo saved.' });
    } catch (err) {
      return this.back(req, res, id, 'repos', { error: errorText(err, 'The repo could not be saved.') });
    }
  }

  @Post(':id/app/extra-repos')
  async addExtraRepo(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.apps.addExtraRepo(id, {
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

  @Post(':id/app/extra-repos/:repoId/delete')
  async removeExtraRepo(@Param('id') id: string, @Param('repoId') repoId: string, @Req() req: Request, @Res() res: Response) {
    await this.apps.removeExtraRepo(id, repoId).catch(() => undefined);
    return this.back(req, res, id, 'repos', { success: 'Extra repo removed.' });
  }

  @Post(':id/app/repos/test')
  async testRepos(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const results = await this.apps.testRepoAccess(id);
      session(req).repoAccess = { projectId: id, results };
      const failed = results.filter((r) => !r.ok).length;
      return this.back(req, res, id, 'repos', failed
        ? { warning: `${failed} of ${results.length} repos could not be reached from the build server.` }
        : { success: 'The build server can clone every repo.' });
    } catch (err) {
      return this.back(req, res, id, 'repos', { error: errorText(err, 'The test could not run.') });
    }
  }

  @Post(':id/app/compose')
  async saveCompose(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.apps.updateCompose(id, {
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
      session(req).composeDraft = { projectId: id, text: str(body.compose) };
      return this.back(req, res, id, 'compose', { error: errorText(err, 'The compose file could not be saved.') });
    }
  }

  @Post(':id/app/env-files')
  async saveEnvFile(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.apps.saveEnvFile(id, {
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
   * time). JSON for env-reveal.js and env-editor.js (`purpose=edit`, to load
   * them into the editor); never cached. Who looked at which file, and why,
   * is logged, never the values.
   */
  @Post(':id/app/env-files/:fileId/reveal')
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
      const file = await this.apps.revealEnvFile(id, fileId);
      const why = body?.purpose === 'edit' ? 'opened for editing by' : 'shown to';
      this.logger.log(`Env file ${file.name} of Project ${id} ${why} user ${me.id}`);
      return res.status(200).json({ name: file.name, content: file.content });
    } catch (err) {
      if (err instanceof NotFoundException) return res.status(404).json({ message: 'Env file not found' });
      if (err instanceof SecretDecryptError) return res.status(409).json({ message: err.message });
      return res.status(500).json({ message: 'The env file could not be decrypted. Paste it again to replace it.' });
    }
  }

  @Post(':id/app/env-files/:fileId/delete')
  async deleteEnvFile(@Param('id') id: string, @Param('fileId') fileId: string, @Req() req: Request, @Res() res: Response) {
    await this.apps.deleteEnvFile(id, fileId).catch(() => undefined);
    return this.back(req, res, id, 'env', { success: 'Env file deleted. Servers keep the old copy until the next deployment.' });
  }

  @Post(':id/app/webhook')
  async saveWebhook(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const secret = await this.apps.setWebhook(id, { enabled: checked(body.enabled), watchPaths: str(body.watchPaths) });
      return this.back(req, res, id, 'webhook', secret
        ? { success: 'Webhook turned on. Copy the secret now; it is not shown again.', webhookSecret: secret }
        : { success: 'Webhook saved.' });
    } catch (err) {
      return this.back(req, res, id, 'webhook', { error: errorText(err, 'The webhook could not be saved.') });
    }
  }

  @Post(':id/app/webhook/regenerate')
  async regenerateWebhook(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const secret = await this.apps.regenerateWebhook(id);
      return this.back(req, res, id, 'webhook', {
        success: 'New URL and secret created; the old ones no longer work. Update the hook in your git host.',
        webhookSecret: secret,
      });
    } catch (err) {
      return this.back(req, res, id, 'webhook', { error: errorText(err, 'The webhook could not be changed.') });
    }
  }

  /** Removes the deployment setup and history; the Project itself stays. */
  @Post(':id/app/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      await this.apps.remove(id);
      setFlash(req, { success: 'Deployment removed from this Project. Its containers were left running; stop them first if needed.' });
      return redirectWithSession(req, res, `/projects/${id}`);
    } catch (err) {
      return this.back(req, res, id, 'settings', { error: errorText(err, 'The deployment could not be removed.') });
    }
  }
}

/** Old /services links: each Service became a Project's app. */
@Controller('services')
@UseGuards(AdminAuthGuard)
export class LegacyServicesController {
  constructor(private readonly apps: ProjectAppsService) {}

  @Get()
  list(@Res() res: Response) {
    return res.redirect(301, '/projects');
  }

  @Get('new')
  newForm(@Res() res: Response) {
    return res.redirect(301, '/projects/new');
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const projectId = await this.apps.findByLegacyServiceId(id);
    const tab = typeof req.query.tab === 'string' ? req.query.tab : '';
    const map: Record<string, string> = { overview: 'app' };
    const target = projectId ? `/projects/${projectId}?tab=${encodeURIComponent(map[tab] ?? (tab || 'app'))}` : '/projects';
    return res.redirect(301, target);
  }
}
