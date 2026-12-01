import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from '../projects/projects.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { NotificationTypesService } from '../notification-types/notification-types.service';
import { RoutingService } from '../routing/routing.service';
import { DeliveryQueue } from '../queue/delivery-queue.service';
import { RedisService } from '../redis/redis.service';

function takeFlash(req: Request) {
  const session = (req as any).session;
  const flash = session?.flash || null;
  if (session?.flash) delete session.flash;
  return flash;
}

/**
 * Live configuration counts and live queue state only. There is deliberately
 * no Notification or Delivery history to show (ADR 0001).
 */
@Controller('admin')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class DashboardController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly integrations: IntegrationsService,
    private readonly notificationTypes: NotificationTypesService,
    private readonly routing: RoutingService,
    private readonly queue: DeliveryQueue,
    private readonly redis: RedisService,
  ) {}

  @Get()
  getRoot(@Res() res: Response) {
    return res.redirect('/admin/dashboard');
  }

  @Get('dashboard')
  async getDashboard(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const [projects, integrations, typeCount, enabledRouteCount, queue] =
      await Promise.all([
        this.projects.countAll(),
        this.integrations.countAll(),
        this.notificationTypes.count(),
        this.routing.countEnabledRoutes(),
        this.queue.status(),
      ]);

    return res.render('admin/dashboard', {
      title: 'Dashboard — DevRelay',
      activeNav: 'dashboard',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash: takeFlash(req),
      projectCount: projects.total,
      enabledProjectCount: projects.enabled,
      integrationCount: integrations.total,
      enabledIntegrationCount: integrations.enabled,
      typeCount,
      enabledRouteCount,
      queue,
    });
  }

  @Get('queue')
  async getQueue(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const [queue, redisUp] = await Promise.all([
      this.queue.status(),
      this.redis.isHealthy(),
    ]);

    return res.render('admin/queue', {
      title: 'Queue Status — DevRelay',
      activeNav: 'queue',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash: takeFlash(req),
      queue,
      redisUp: redisUp && queue.available,
    });
  }
}
