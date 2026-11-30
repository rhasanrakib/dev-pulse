import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/csrf.guard';

@Controller('admin')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class DashboardController {
  @Get()
  getRoot(@Res() res: Response) {
    return res.redirect('/admin/dashboard');
  }

  @Get('dashboard')
  getDashboard(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    return res.render('admin/dashboard', {
      title: 'Dashboard — DevRelay',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash: session?.flash || {},
      activeNav: 'dashboard',
    });
  }
}
