import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { IntegrationsService } from './integrations.service';
import { ProjectsService } from '../projects/projects.service';
import type { ProjectDocument } from '../projects/schemas/project.schema';
import { ConfigCacheInvalidationError } from '../cache/config-cache.service';
import type { ProviderSendResult } from '../providers/interfaces/notification-provider.interface';
import type { BotIdentityInput } from './interfaces/bot-identity-input.interface';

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

/** Bot identity form fields; the service keeps only the Provider's own. */
function pickBotIdentity(body: any): BotIdentityInput {
  const pick = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return {
    username: pick(body.username),
    avatarUrl: pick(body.avatarUrl),
    slackUsername: pick(body.slackUsername),
    slackIconUrl: pick(body.slackIconUrl),
    slackIconEmoji: pick(body.slackIconEmoji),
  };
}

@Controller('admin/integrations')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class IntegrationsController {
  constructor(
    private readonly integrationsService: IntegrationsService,
    private readonly projectsService: ProjectsService,
  ) {}

  /** id → Project, for rendering an Integration's Project names. */
  private async projectLookup(): Promise<{
    projects: ProjectDocument[];
    projectsById: Record<string, ProjectDocument>;
  }> {
    const projects = await this.projectsService.findAll();
    const projectsById = Object.fromEntries(
      projects.map((p) => [p._id.toString(), p]),
    );
    return { projects, projectsById };
  }

  @Get()
  async listIntegrations(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const [integrations, { projectsById }] = await Promise.all([
      this.integrationsService.findAll(),
      this.projectLookup(),
    ]);

    return res.render('admin/integrations/index', {
      title: 'Integrations — Dev Pulse',
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      integrations,
      projectsById,
    });
  }

  @Get('new')
  async newIntegrationForm(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const { projects } = await this.projectLookup();

    return res.render('admin/integrations/new', {
      title: 'New Integration — Dev Pulse',
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      projects,
    });
  }

  @Post()
  async createIntegration(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { name, provider, webhookUrl, projectIds } = body;

    try {
      const integration = await this.integrationsService.create({
        name,
        provider,
        webhookUrl,
        projectIds,
        ...pickBotIdentity(body),
      });

      session.flash = {
        success: `Integration "${integration.name}" created with AES-256-GCM encrypted credentials.`,
      };
      return redirectWithSession(req, res, '/admin/integrations');
    } catch (err: any) {
      session.flash = {
        error: err.message || 'Failed to create integration.',
      };
      return redirectWithSession(req, res, '/admin/integrations/new');
    }
  }

  @Get(':id')
  async showIntegration(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const integration = await this.integrationsService
      .findById(id)
      .catch(() => null);

    if (!integration) {
      session.flash = { error: 'Integration not found.' };
      return redirectWithSession(req, res, '/admin/integrations');
    }

    const { projectsById } = await this.projectLookup();

    return res.render('admin/integrations/show', {
      title: `${integration.name} — Dev Pulse`,
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      integration,
      projectsById,
    });
  }

  @Get(':id/edit')
  async editIntegrationForm(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const integration = await this.integrationsService
      .findById(id)
      .catch(() => null);

    if (!integration) {
      session.flash = { error: 'Integration not found.' };
      return redirectWithSession(req, res, '/admin/integrations');
    }

    const { projects } = await this.projectLookup();

    return res.render('admin/integrations/edit', {
      title: `Edit ${integration.name} — Dev Pulse`,
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      integration,
      projects,
      assignedProjectIds: (integration.projectIds ?? []).map((p) =>
        p.toString(),
      ),
    });
  }

  @Post(':id')
  async updateIntegration(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { name, webhookUrl, projectIds } = body;

    try {
      await this.integrationsService.update(id, {
        name,
        webhookUrl,
        projectIds,
        ...pickBotIdentity(body),
      });
      session.flash = {
        success: 'Integration updated successfully.',
      };
      return redirectWithSession(req, res, '/admin/integrations');
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Saved in MongoDB, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
        return redirectWithSession(req, res, '/admin/integrations');
      }
      session.flash = {
        error: err.message || 'Failed to update integration.',
      };
      return redirectWithSession(req, res, `/admin/integrations/${id}/edit`);
    }
  }

  @Post(':id/toggle')
  async toggleIntegration(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const integration = await this.integrationsService.toggleEnabled(id);
      session.flash = {
        success: `Integration "${integration.name}" is now ${integration.enabled ? 'Enabled' : 'Disabled'}.`,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Saved in MongoDB, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to toggle integration.',
        };
      }
    }

    return redirectWithSession(req, res, '/admin/integrations');
  }

  @Post(':id/delete')
  async deleteIntegration(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      await this.integrationsService.delete(id);
      session.flash = {
        success: 'Integration deleted permanently.',
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Deleted from MongoDB, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to delete integration.',
        };
      }
    }

    return redirectWithSession(req, res, '/admin/integrations');
  }

  @Post(':id/test')
  async testIntegration(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    let result: ProviderSendResult;
    try {
      result = await this.integrationsService.sendTestNotification(id);
    } catch (err) {
      session.flash = {
        error:
          err instanceof NotFoundException
            ? 'Integration not found.'
            : 'Test failed: unexpected error.',
      };
      return redirectWithSession(req, res, '/admin/integrations');
    }

    session.flash = result.success
      ? { success: `Test passed: provider responded HTTP ${result.statusCode}.` }
      : { error: `Test failed: ${result.error}.` };

    return redirectWithSession(req, res, `/admin/integrations/${id}`);
  }
}
