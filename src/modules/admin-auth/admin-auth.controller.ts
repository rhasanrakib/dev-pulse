import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthService } from './services/admin-auth.service';
import { AdminRateLimiterService } from './services/admin-rate-limiter.service';
import { CsrfGuard } from './guards/csrf.guard';

@Controller('admin')
@UseGuards(CsrfGuard)
export class AdminAuthController {
  constructor(
    private readonly authService: AdminAuthService,
    private readonly rateLimiter: AdminRateLimiterService,
  ) {}

  @Get('login')
  getLogin(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    if (session?.adminUser) {
      return res.redirect('/admin/dashboard');
    }

    const flash = session?.flash || {};
    if (session) {
      delete session.flash;
    }

    return res.render('admin/login', {
      title: 'Admin Login — DevRelay',
      flash,
      csrfToken: session?.csrfToken,
    });
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async postLogin(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Record<string, string>,
  ) {
    const session = (req as any).session;
    const ip = req.ip || req.socket.remoteAddress || '127.0.0.1';

    // Check login rate limit
    const isLimited = await this.rateLimiter.isRateLimited(ip);
    if (isLimited) {
      return res.status(HttpStatus.TOO_MANY_REQUESTS).render('admin/login', {
        title: 'Admin Login — DevRelay',
        flash: {
          error: 'Too many login attempts. Please try again after 15 minutes.',
        },
        csrfToken: session?.csrfToken,
      });
    }

    const { username, password } = body;
    if (!username || !password) {
      await this.rateLimiter.recordAttempt(ip);
      if (session) {
        session.flash = { error: 'Username and password are required' };
      }
      return res.redirect('/admin/login');
    }

    const user = await this.authService.validateUser(username, password);
    if (!user) {
      await this.rateLimiter.recordAttempt(ip);
      if (session) {
        session.flash = { error: 'Invalid username or password' };
      }
      return res.redirect('/admin/login');
    }

    // Login successful - reset rate limit and save user to session
    await this.rateLimiter.reset(ip);
    if (session) {
      session.adminUser = {
        id: user._id.toString(),
        username: user.username,
      };
    }

    return res.redirect('/admin/dashboard');
  }

  @Post('logout')
  postLogout(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    if (session) {
      session.destroy(() => {
        res.clearCookie('connect.sid');
        return res.redirect('/admin/login');
      });
    } else {
      return res.redirect('/admin/login');
    }
  }
}
