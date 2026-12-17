import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminForbiddenException } from './admin-forbidden.exception';

/** Shows a page, not JSON, when a signed-in User opens a page they can't use. */
@Catch(AdminForbiddenException)
export class AdminForbiddenFilter implements ExceptionFilter {
  catch(err: AdminForbiddenException, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    if (res.headersSent) return;
    if (req.headers.accept?.includes('application/json') || req.headers['content-type']?.includes('application/json')) {
      res.status(403).json({ statusCode: 403, message: err.message, error: 'Forbidden' });
      return;
    }
    const s = (req as any).session;
    res.status(403).render('admin/forbidden', {
      title: 'No access — Dev Pulse',
      activeNav: null,
      adminUser: s?.adminUser,
      csrfToken: s?.csrfToken,
      flash: null,
      message: err.message,
    });
  }
}
