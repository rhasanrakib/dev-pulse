import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Injectable()
export class AdminAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const session = (req as any).session;
    if (session?.adminUser) {
      res.locals.adminUser = session.adminUser;
      return true;
    }

    const acceptsJson = req.headers.accept?.includes('application/json');
    if (acceptsJson) {
      throw new UnauthorizedException('Admin authentication required');
    }

    res.redirect('/admin/login');
    return false;
  }
}
