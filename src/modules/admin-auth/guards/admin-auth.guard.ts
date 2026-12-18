import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { AREA_KEY } from '../../../common/constants/area.constants';
import type { AreaRule } from '../../../common/interfaces/area.interface';
import { allows, levelForRequest } from '../../../common/methods/access';
import type { AccessLevel, Area } from '../../../common/interfaces/access.interface';
import { AdminAuthService } from '../services/admin-auth.service';
import { AdminForbiddenException } from '../admin-forbidden.exception';

/**
 * Admin pages: the User must be signed in, still exist, be active, and not
 * have been signed out everywhere since (session version). Their access is
 * read fresh on every request, so changes apply at once. With `@Area`, the
 * User also needs `view` to read and `manage` to change.
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AdminAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const session = (req as any).session;
    const wantsJson = !!req.headers.accept?.includes('application/json');

    const user = session?.adminUser ? await this.auth.currentUser(session.adminUser) : null;
    if (!user) {
      if (session?.adminUser) {
        await new Promise<void>((done) => session.regenerate(() => done()));
        (req as any).session.flash = { error: 'You were signed out. Sign in again.' };
      }
      if (wantsJson) throw new UnauthorizedException('Admin authentication required');
      await new Promise<void>((done) => ((req as any).session?.save ? (req as any).session.save(() => done()) : done()));
      res.redirect('/login');
      return false;
    }

    // Keep the session's copy of the name and email current
    session.adminUser = { id: user.id, email: user.email, name: user.name, v: user.v, ...(user.needsEmail ? { needsEmail: true } : {}) };
    res.locals.adminUser = session.adminUser;
    res.locals.access = user.access;
    res.locals.userRole = user.role;
    res.locals.can = (area: Area, level: AccessLevel = 'manage') => allows(user.access, area, level);
    (req as any).currentUser = user;

    // Accounts from before emails must add one before anything else
    if (user.needsEmail && !req.path.startsWith('/account')) {
      if (wantsJson) throw new UnauthorizedException('Add an email to your account first');
      res.redirect('/account');
      return false;
    }

    const rule =
      this.reflector.getAllAndOverride<AreaRule | undefined>(AREA_KEY, [context.getHandler(), context.getClass()]) ?? null;
    if (rule?.area) {
      const needed = levelForRequest(req.method, rule.level);
      if (!allows(user.access, rule.area, needed)) {
        throw new AdminForbiddenException(rule.area, needed, user.access[rule.area]);
      }
    }
    return true;
  }
}
