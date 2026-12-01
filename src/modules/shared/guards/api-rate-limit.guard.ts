import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiRateLimiterService } from '../services/api-rate-limiter.service';

@Injectable()
export class ApiRateLimitGuard implements CanActivate {
  constructor(private readonly rateLimiter: ApiRateLimiterService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const project = (req as any).project;
    const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';

    const result = project?.id
      ? await this.rateLimiter.checkProjectRateLimit(project.id)
      : await this.rateLimiter.checkUnauthRateLimit(clientIp);

    res.setHeader('X-RateLimit-Limit', result.limit.toString());
    res.setHeader('X-RateLimit-Remaining', result.remaining.toString());
    res.setHeader('X-RateLimit-Reset', result.resetSeconds.toString());

    if (!result.allowed) {
      res.setHeader('Retry-After', result.resetSeconds.toString());
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Rate limit exceeded. Please retry later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
