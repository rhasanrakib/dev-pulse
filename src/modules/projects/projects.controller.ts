import {
  Body,
  Controller,
  forwardRef,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from './projects.service';
import { ConfigCacheInvalidationError } from '../cache/config-cache.service';
import { NotificationTypesService } from '../notification-types/notification-types.service';
import {
  buildRegisterTypeCurl,
  buildSendEmailCurl,
  buildSendSmsCurl,
  buildSendNotificationCurl,
} from '../../common/methods/curl-example';
import { groupNotificationTypes } from '../../common/methods/notification-type-key';
import { Area } from '../../common/decorators/area.decorator';
import { allows } from '../../common/methods/access';
import { SecretDecryptError } from '../../common/methods/crypto.util';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';
import { ProjectAppsService } from './project-apps.service';
import { ProjectTagsService } from './project-tags.service';
import { ProjectAppPageService } from './project-app-page.service';
import { DEPLOY_TABS, PROJECT_TABS } from '../../common/constants/projects.constants';
import type { ProjectTab } from './interfaces/project-app-page.interface';

function redirectWithSession(req: Request, res: Response, url: string) {
  const session = (req as any).session;
  if (session && typeof session.save === 'function') {
    session.save(() => {
      res.redirect(url);
    });
  } else {
    res.redirect(url);
  }
}

@Controller('projects')
@Area('notify')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ProjectsController {
  constructor(
    private readonly projectsService: ProjectsService,
    @Inject(forwardRef(() => NotificationTypesService))
    private readonly notificationTypesService: NotificationTypesService,
    private readonly apps: ProjectAppsService,
    private readonly appPage: ProjectAppPageService,
    private readonly tags: ProjectTagsService,
  ) {}

  /** Tags for the form's dropdown, and the Project's current tag name. */
  private async tagLocals(tagId?: unknown) {
    const tags = await this.tags.findAll();
    const current = tagId ? tags.find((t) => String(t._id) === String(tagId)) : null;
    return { tags, tagName: current?.name ?? '' };
  }

  @Get()
  async listProjects(
    @Query('q') query: string,
    @Query('view') viewParam: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const [projects, tags] = await Promise.all([this.projectsService.findAll(query), this.tags.findAll()]);
    // The choice is remembered for the session; `?view=` switches it
    if (viewParam === 'list' || viewParam === 'tags') session.projectsView = viewParam;
    const view: 'list' | 'tags' = session?.projectsView === 'tags' ? 'tags' : 'list';
    const tagsById = new Map(tags.map((t) => [String(t._id), t]));
    // Tag view: one group per tag that has Projects, by name, then the untagged ones
    const tagGroups = tags
      .map((t) => ({ tag: t, projects: projects.filter((p) => String(p.tagId ?? '') === String(t._id)) }))
      .filter((g) => g.projects.length > 0);
    const untagged = projects.filter((p) => !p.tagId || !tagsById.has(String(p.tagId)));
    if (untagged.length) tagGroups.push({ tag: null as any, projects: untagged });

    return res.render('admin/projects/index', {
      title: 'Projects — Dev Pulse',
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      projects,
      searchQuery: query || '',
      view,
      tagGroups,
      tagNameOf: (p: { tagId?: unknown }) => (p.tagId ? tagsById.get(String(p.tagId))?.name ?? '' : ''),
    });
  }

  @Get('new')
  async newProjectForm(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    return res.render('admin/projects/new', {
      title: 'New Project — Dev Pulse',
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      ...(await this.tagLocals()),
    });
  }

  @Post()
  async createProject(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const {
      name,
      slug,
      description,
      allowedIps,
      tag,
    } = body;

    try {
      const { project, rawApiKey } = await this.projectsService.create({
        name,
        slug,
        description,
        allowedIps,
        tag: typeof tag === 'string' ? tag : '',
      });

      session.flash = {
        success: `Project "${project.name}" created. Its API key is below; you can copy it again any time from this page.`,
        apiKey: rawApiKey,
        keyId: project.apiKeyId,
      };

      return redirectWithSession(
        req,
        res,
        `/projects/${project._id.toString()}`,
      );
    } catch (err: any) {
      session.flash = {
        error: err.message || 'Failed to create project.',
      };
      return redirectWithSession(req, res, '/projects/new');
    }
  }

  @Get(':id')
  async showProject(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
    @Query('tab') tabParam?: string,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const project = await this.projectsService.findById(id).catch(() => null);
    if (!project) {
      session.flash = { error: 'Project not found.' };
      return redirectWithSession(req, res, '/projects');
    }

    // The app tabs belong to the Deploy area: shown only with access to it
    const me = (req as any).currentUser as CurrentUser | undefined;
    const canSeeDeploy = allows(me?.access, 'deploy', 'view');
    const app = canSeeDeploy ? await this.apps.findById(id) : null;
    const tabs = this.appPage.tabsFor(canSeeDeploy, !!app);
    const tab = (tabs.find((t) => t[0] === tabParam)?.[0] ?? 'overview') as ProjectTab;
    const latestDeployment = app ? await this.appPage.latest(project._id) : null;

    const base = {
      title: `${project.name} — Dev Pulse`,
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      project,
      tab,
      tabs,
      allTabs: PROJECT_TABS,
      deployTabs: DEPLOY_TABS,
      app,
      latestDeployment,
    };

    if ((DEPLOY_TABS as readonly string[]).includes(tab)) {
      // Without an app, the App tab only offers to set one up
      const appLocals = app ? await this.appPage.locals(req, app, tab) : {};
      return res.render('admin/projects/show', { ...base, ...appLocals });
    }

    if (tab === 'project') {
      return res.render('admin/projects/show', base);
    }

    const notificationTypes =
      (await this.notificationTypesService.findByProject(id)) || [];
    const messaging = await this.projectsService.findMessagingIntegrations(id);

    if (tab === 'overview') {
      const routed = await this.projectsService.routedTypeIds(id);
      const active = notificationTypes.filter((t) => t.enabled);
      const nameOf = (defaultId: unknown, list: { _id: unknown; key: string | null; name: string; enabled: boolean }[]) =>
        list.find((d) => String(d._id) === String(defaultId ?? '')) ?? null;
      return res.render('admin/projects/show', {
        ...base,
        typeCounts: { total: notificationTypes.length, active: active.length },
        routedCount: active.filter((t) => routed.has(t._id.toString())).length,
        unroutedTypes: active.filter((t) => !routed.has(t._id.toString())).map((t) => t.key),
        messagingSummary: {
          email: messaging.email.length,
          sms: messaging.sms.length,
          defaultEmail: nameOf(project.defaultEmailIntegrationId, messaging.email),
          defaultSms: nameOf(project.defaultSmsIntegrationId, messaging.sms),
        },
        ...(app ? await this.appPage.summary(app) : {}),
      });
    }

    // Honours X-Forwarded-Proto when TRUST_PROXY is set
    const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
    const curlExamples = Object.fromEntries(
      notificationTypes.map((t) => [
        t._id.toString(),
        buildSendNotificationCurl(apiBaseUrl, t),
      ]),
    );

    const keyOf = (defaultId: unknown, list: { _id: unknown; key: string | null }[]) =>
      list.find((d) => String(d._id) === String(defaultId ?? ''))?.key ?? undefined;
    const emailKey = keyOf(project.defaultEmailIntegrationId, messaging.email) ?? messaging.email[0]?.key ?? undefined;
    const smsKey = keyOf(project.defaultSmsIntegrationId, messaging.sms) ?? messaging.sms[0]?.key ?? undefined;

    const apiKeyKept = await this.projectsService.apiKeyKept(id);

    return res.render('admin/projects/show', {
      ...base,
      notificationTypes,
      notificationTypeGroups: groupNotificationTypes(notificationTypes),
      curlExamples,
      registerTypeCurl: buildRegisterTypeCurl(apiBaseUrl),
      messaging,
      emailCurl: buildSendEmailCurl(apiBaseUrl, emailKey),
      smsCurl: buildSendSmsCurl(apiBaseUrl, smsKey),
      apiKeyKept,
    });
  }

  /**
   * The Project's full API key as JSON, for the Show and Copy buttons.
   * A POST (so it needs the CSRF token) and never cached; the key is not in
   * the page itself.
   */
  @Post(':id/api-key')
  async revealKey(@Param('id') id: string, @Res() res: Response) {
    res.set('Cache-Control', 'no-store');
    let result: Awaited<ReturnType<ProjectsService['revealApiKey']>> | null;
    try {
      result = await this.projectsService.revealApiKey(id);
    } catch (err) {
      if (err instanceof SecretDecryptError) return res.status(409).json({ message: err.message });
      result = null;
    }
    if (!result) return res.status(404).json({ message: 'Project not found.' });
    if (!result.apiKey) {
      return res.status(409).json({
        message:
          result.reason === 'revoked'
            ? 'This Project has no API key. Generate one first.'
            : 'This key was created before Dev Pulse kept keys. Rotate it once to get one you can copy.',
      });
    }
    return res.status(200).json({ apiKey: result.apiKey });
  }

  @Post(':id/messaging-defaults')
  async setMessagingDefaults(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    try {
      await this.projectsService.setMessagingDefaults(id, {
        email: typeof body.defaultEmailIntegrationId === 'string' ? body.defaultEmailIntegrationId : '',
        sms: typeof body.defaultSmsIntegrationId === 'string' ? body.defaultSmsIntegrationId : '',
      });
      session.flash = { success: 'Default Email and SMS Integrations saved.' };
    } catch (err: any) {
      session.flash = { error: err?.message || 'Failed to save the defaults.' };
    }
    return redirectWithSession(req, res, `/projects/${id}?tab=notifications#messaging`);
  }

  @Get(':id/edit')
  async editProjectForm(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const project = await this.projectsService.findById(id).catch(() => null);
    if (!project) {
      session.flash = { error: 'Project not found.' };
      return redirectWithSession(req, res, '/projects');
    }

    return res.render('admin/projects/edit', {
      title: `Edit ${project.name} — Dev Pulse`,
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      project,
      ...(await this.tagLocals(project.tagId)),
    });
  }

  @Post(':id')
  async updateProject(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const {
      name,
      description,
      allowedIps,
      tag,
    } = body;

    try {
      await this.projectsService.update(id, {
        name,
        description,
        allowedIps,
        tag: typeof tag === 'string' ? tag : '',
      });
      session.flash = {
        success: 'Project details updated successfully.',
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Project updated in database, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to update project.',
        };
        return redirectWithSession(req, res, `/projects/${id}/edit`);
      }
    }

    return redirectWithSession(req, res, `/projects/${id}`);
  }

  @Post(':id/toggle')
  async toggleProject(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const project = await this.projectsService.toggleEnabled(id);
      session.flash = {
        success: `Project "${project.name}" is now ${project.enabled ? 'Enabled' : 'Disabled'}.`,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Project status toggled, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to toggle project status.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${id}?tab=project`);
  }

  @Post(':id/rotate-key')
  async rotateKey(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const { project, rawApiKey } =
        await this.projectsService.rotateApiKey(id);
      session.flash = {
        success: `API key rotated for "${project.name}". The old key is immediately invalid.`,
        apiKey: rawApiKey,
        keyId: project.apiKeyId,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'API key rotated, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to rotate API key.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${id}?tab=notifications#api-key`);
  }

  @Post(':id/revoke-key')
  async revokeKey(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const project = await this.projectsService.revokeApiKey(id);
      session.flash = {
        warning: `API key revoked for "${project.name}". Incoming API requests using this key will be rejected.`,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'API key revoked, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to revoke API key.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${id}?tab=notifications#api-key`);
  }

  @Post(':id/regenerate-key')
  async regenerateKey(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const { project, rawApiKey } =
        await this.projectsService.regenerateApiKey(id);
      session.flash = {
        success: `New API key generated for "${project.name}".`,
        apiKey: rawApiKey,
        keyId: project.apiKeyId,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'API key regenerated, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to regenerate API key.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${id}?tab=notifications#api-key`);
  }

  @Post(':id/delete')
  async deleteProject(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      await this.projectsService.delete(id);
      session.flash = {
        success: 'Project deleted successfully.',
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Project deleted, but Redis cache invalidation failed. Please flush the cache from Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to delete project.',
        };
      }
    }

    return redirectWithSession(req, res, '/projects');
  }
}
