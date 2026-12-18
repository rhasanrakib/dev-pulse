import {
  Body,
  Controller,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { NotificationTypesService } from './notification-types.service';
import { ConfigCacheInvalidationError } from '../cache/config-cache.service';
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

@Controller('projects/:projectId/notification-types')
@Area('notify')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class NotificationTypesAdminController {
  constructor(
    private readonly notificationTypesService: NotificationTypesService,
  ) {}

  @Post()
  async createNotificationType(
    @Param('projectId') projectId: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { key, name, description } = body;

    try {
      const created = await this.notificationTypesService.create(projectId, {
        key,
        name,
        description,
      });

      session.flash = {
        success: `Notification type "${created.key}" created successfully.`,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Notification type created, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to create notification type.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${projectId}?tab=notifications#notification-types`);
  }

  @Post(':typeId')
  async updateNotificationType(
    @Param('projectId') projectId: string,
    @Param('typeId') typeId: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;
    const { name, description } = body;

    try {
      await this.notificationTypesService.update(typeId, {
        name,
        description,
      });

      session.flash = {
        success: 'Notification type updated successfully.',
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Notification type updated, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to update notification type.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${projectId}?tab=notifications#notification-types`);
  }

  @Post(':typeId/toggle')
  async toggleNotificationType(
    @Param('projectId') projectId: string,
    @Param('typeId') typeId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      const toggled =
        await this.notificationTypesService.toggleEnabled(typeId);
      session.flash = {
        success: `Notification type "${toggled.key}" is now ${toggled.enabled ? 'Enabled' : 'Disabled'}.`,
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Notification type toggled, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to toggle notification type status.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${projectId}?tab=notifications#notification-types`);
  }

  @Post(':typeId/delete')
  async deleteNotificationType(
    @Param('projectId') projectId: string,
    @Param('typeId') typeId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const session = (req as any).session;

    try {
      await this.notificationTypesService.delete(typeId);
      session.flash = {
        success: 'Notification type deleted successfully.',
      };
    } catch (err: any) {
      if (err instanceof ConfigCacheInvalidationError) {
        session.flash = {
          warning:
            'Notification type deleted, but Redis cache invalidation failed. Flush config cache in Settings.',
        };
      } else {
        session.flash = {
          error: err.message || 'Failed to delete notification type.',
        };
      }
    }

    return redirectWithSession(req, res, `/projects/${projectId}?tab=notifications#notification-types`);
  }
}
