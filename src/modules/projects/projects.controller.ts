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

@Controller('admin/projects')
@Area('notify')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ProjectsController {
  constructor(
    private readonly projectsService: ProjectsService,
    @Inject(forwardRef(() => NotificationTypesService))
    private readonly notificationTypesService: NotificationTypesService,
  ) {}

  @Get()
  async listProjects(
    @Query('q') query: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const projects = await this.projectsService.findAll(query);

    return res.render('admin/projects/index', {
      title: 'Projects — Dev Pulse',
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      projects,
      searchQuery: query || '',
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
    } = body;

    try {
      const { project, rawApiKey } = await this.projectsService.create({
        name,
        slug,
        description,
        allowedIps,
      });

      session.flash = {
        success: `Project "${project.name}" created. Its API key is below; you can copy it again any time from this page.`,
        apiKey: rawApiKey,
        keyId: project.apiKeyId,
      };

      return redirectWithSession(
        req,
        res,
        `/admin/projects/${project._id.toString()}`,
      );
    } catch (err: any) {
      session.flash = {
        error: err.message || 'Failed to create project.',
      };
      return redirectWithSession(req, res, '/admin/projects/new');
    }
  }

  @Get(':id')
  async showProject(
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
      return redirectWithSession(req, res, '/admin/projects');
    }

    const notificationTypes =
      (await this.notificationTypesService.findByProject(id)) || [];
    // Honours X-Forwarded-Proto when TRUST_PROXY is set
    const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
    const curlExamples = Object.fromEntries(
      notificationTypes.map((t) => [
        t._id.toString(),
        buildSendNotificationCurl(apiBaseUrl, t),
      ]),
    );

    const messaging = await this.projectsService.findMessagingIntegrations(id);
    const keyOf = (defaultId: unknown, list: { _id: unknown; key: string | null }[]) =>
      list.find((d) => String(d._id) === String(defaultId ?? ''))?.key ?? undefined;
    const emailKey = keyOf(project.defaultEmailIntegrationId, messaging.email) ?? messaging.email[0]?.key ?? undefined;
    const smsKey = keyOf(project.defaultSmsIntegrationId, messaging.sms) ?? messaging.sms[0]?.key ?? undefined;

    const services = await this.projectsService.findServicesSummary(id);
    const apiKeyKept = await this.projectsService.apiKeyKept(id);

    return res.render('admin/projects/show', {
      title: `${project.name} — Dev Pulse`,
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      project,
      notificationTypes,
      notificationTypeGroups: groupNotificationTypes(notificationTypes),
      curlExamples,
      registerTypeCurl: buildRegisterTypeCurl(apiBaseUrl),
      messaging,
      emailCurl: buildSendEmailCurl(apiBaseUrl, emailKey),
      smsCurl: buildSendSmsCurl(apiBaseUrl, smsKey),
      services,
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
    const result = await this.projectsService.revealApiKey(id).catch(() => null);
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
    return redirectWithSession(req, res, `/admin/projects/${id}#messaging`);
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
      return redirectWithSession(req, res, '/admin/projects');
    }

    return res.render('admin/projects/edit', {
      title: `Edit ${project.name} — Dev Pulse`,
      activeNav: 'projects',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      project,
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
    } = body;

    try {
      await this.projectsService.update(id, {
        name,
        description,
        allowedIps,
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
        return redirectWithSession(req, res, `/admin/projects/${id}/edit`);
      }
    }

    return redirectWithSession(req, res, `/admin/projects/${id}`);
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

    return redirectWithSession(req, res, `/admin/projects/${id}`);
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

    return redirectWithSession(req, res, `/admin/projects/${id}`);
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

    return redirectWithSession(req, res, `/admin/projects/${id}`);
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

    return redirectWithSession(req, res, `/admin/projects/${id}`);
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

    return redirectWithSession(req, res, '/admin/projects');
  }
}
