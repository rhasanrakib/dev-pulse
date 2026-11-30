import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/csrf.guard';
import { IntegrationsService } from './integrations.service';
import { ConfigCacheInvalidationError } from '../cache/config-cache.service';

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

@Controller('admin/integrations')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class IntegrationsController {
  constructor(private readonly integrationsService: IntegrationsService) {}

  @Get()
  async listIntegrations(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    const integrations = await this.integrationsService.findAll();

    return res.render('admin/integrations/index', {
      title: 'Integrations - DevRelay',
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      integrations,
    });
  }

  @Get('new')
  async newIntegrationForm(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) {
      delete session.flash;
    }

    return res.render('admin/integrations/new', {
      title: 'New Integration - DevRelay',
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
    });
  }

  @Post()
  async createIntegration(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { name, provider, webhookUrl, username, avatarUrl } = body;

    try {
      const integration = await this.integrationsService.create({
        name,
        provider,
        webhookUrl,
        username,
        avatarUrl,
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

    return res.render('admin/integrations/edit', {
      title: `Edit ${integration.name} - DevRelay`,
      activeNav: 'integrations',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      integration,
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
    const { name, webhookUrl, username, avatarUrl } = body;

    try {
      await this.integrationsService.update(id, {
        name,
        webhookUrl,
        username,
        avatarUrl,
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
}
