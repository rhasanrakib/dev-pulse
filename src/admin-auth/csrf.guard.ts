import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const session = (req as any).session;
    if (session) {
      if (!session.csrfToken) {
        session.csrfToken = crypto.randomBytes(32).toString('hex');
      }
      res.locals.csrfToken = session.csrfToken;
    }

    const method = req.method.toUpperCase();
    // Only check mutating methods
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      const token =
        req.body?._csrf ||
        req.headers['x-csrf-token'] ||
        req.headers['csrf-token'];

      if (!session?.csrfToken || !token || token !== session.csrfToken) {
        throw new ForbiddenException('Invalid or missing CSRF token');
      }
    }

    return true;
  }
}
