import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProjectsService } from '../projects.service';
import { AppConfigService } from '../../config/app-config.service';
import { parseApiKey, verifyApiKeySecret } from '../../../common/methods/api-key.util';
import { isIpAllowed } from '../../../common/methods/ip-matcher';
import { ApiRateLimiterService } from '../../shared/services/api-rate-limiter.service';
import type { RateLimitResult } from '../../shared/interfaces/rate-limit-result.interface';

@Injectable()
export class ProjectApiKeyGuard implements CanActivate {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly config: AppConfigService,
    private readonly rateLimiter: ApiRateLimiterService,
  ) {}

  private applyRateLimitHeaders(res: Response, result: RateLimitResult): void {
    res.setHeader('X-RateLimit-Limit', result.limit.toString());
    res.setHeader('X-RateLimit-Remaining', result.remaining.toString());
    res.setHeader('X-RateLimit-Reset', result.resetSeconds.toString());
  }

  private async enforceUnauthRateLimit(
    clientIp: string,
    res: Response,
  ): Promise<void> {
    const result = await this.rateLimiter.checkUnauthRateLimit(clientIp);
    this.applyRateLimitHeaders(res, result);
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
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    // Guard rule: Project API keys only ever reach the backend under /api/
    if (!req.path.startsWith('/api/')) {
      throw new ForbiddenException('Project API keys cannot access admin routes');
    }

    const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-api-key'];

    let rawToken: string | undefined;

    if (authHeader && typeof authHeader === 'string') {
      const parts = authHeader.trim().split(' ');
      if (parts.length === 2 && parts[0].toLowerCase() === 'bearer') {
        rawToken = parts[1];
      }
    } else if (apiKeyHeader && typeof apiKeyHeader === 'string') {
      rawToken = apiKeyHeader.trim();
    }

    if (!rawToken) {
      await this.enforceUnauthRateLimit(clientIp, res);
      throw new UnauthorizedException('Missing or malformed Bearer API key');
    }

    const parsed = parseApiKey(rawToken);
    if (!parsed) {
      await this.enforceUnauthRateLimit(clientIp, res);
      throw new UnauthorizedException('Invalid API key format');
    }

    const { keyId, secret } = parsed;
    const project = await this.projectsService.findCachedAuthByApiKeyId(keyId);

    if (!project || !project.apiKeyHash) {
      await this.enforceUnauthRateLimit(clientIp, res);
      throw new UnauthorizedException('Invalid or revoked API key');
    }

    const isSecretValid = verifyApiKeySecret(
      secret,
      project.apiKeyHash,
      this.config.apiKeyPepper,
    );

    if (!isSecretValid) {
      await this.enforceUnauthRateLimit(clientIp, res);
      throw new UnauthorizedException('Invalid or revoked API key');
    }

    if (!project.enabled) {
      throw new ForbiddenException('Project is disabled');
    }

    if (!isIpAllowed(clientIp, project.allowedIps)) {
      throw new ForbiddenException(
        `IP address ${clientIp} is not authorized for this project`,
      );
    }

    // Apply per-project rate limit
    const rateResult = await this.rateLimiter.checkProjectRateLimit(project.id);
    this.applyRateLimitHeaders(res, rateResult);
    if (!rateResult.allowed) {
      res.setHeader('Retry-After', rateResult.resetSeconds.toString());
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Project API rate limit exceeded. Please retry later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Attach project payload to request
    (req as any).project = project;

    return true;
  }
}
