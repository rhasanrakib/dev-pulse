import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ConfigCacheInvalidationError } from '../cache/config-cache.service';
import { ProjectsService } from '../projects/projects.service';
import { RoutingService } from './routing.service';
import { Area } from '../../common/decorators/area.decorator';

function redirectWithSession(req: Request, res: Response, url: string) {
  const session = (req as any).session;
  if (session && typeof session.save === 'function') {
    session.save(() => res.redirect(url));
  } else {
    res.redirect(url);
  }
}

function matrixUrl(projectId?: string) {
  return projectId && isValidObjectId(projectId)
    ? `/admin/routing?projectId=${projectId}`
    : '/admin/routing';
}

@Controller('admin/routing')
@Area('notify')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class RoutingController {
  constructor(
    private readonly routing: RoutingService,
    private readonly projects: ProjectsService,
  ) {}

  @Get()
  async showMatrix(
    @Query('projectId') projectId: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const flash = session?.flash || null;
    if (session?.flash) delete session.flash;

    const projects = await this.projects.findAll();
    const selected =
      projects.find((p) => p._id.toString() === projectId) ?? projects[0];
    const matrix = selected
      ? await this.routing.getMatrix(selected._id.toString())
      : null;

    return res.render('admin/routing', {
      title: 'Routing Matrix — Dev Pulse',
      activeNav: 'routing',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash,
      projects,
      selectedProject: selected ?? null,
      matrix,
    });
  }

  @Post('routes')
  async setRoute(
    @Body()
    body: {
      projectId?: string;
      notificationTypeId?: string;
      integrationId?: string;
      enabled?: string;
    },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { projectId = '', notificationTypeId = '', integrationId = '' } =
      body;
    const enabled = body.enabled === 'true';

    try {
      await this.routing.setRoute(
        projectId,
        notificationTypeId,
        integrationId,
        enabled,
      );
      session.flash = {
        success: `Route ${enabled ? 'enabled' : 'disabled'}.`,
      };
    } catch (err: any) {
      session.flash =
        err instanceof ConfigCacheInvalidationError
          ? {
              warning:
                'Route saved in MongoDB, but Redis cache invalidation failed. Retry or flush the config cache in Settings.',
            }
          : { error: err.message || 'Failed to update route.' };
    }

    return redirectWithSession(req, res, matrixUrl(projectId));
  }
}
