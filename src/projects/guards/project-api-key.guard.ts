import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { ProjectsService } from '../projects.service';
import { AppConfigService } from '../../config/app-config.service';
import { parseApiKey, verifyApiKeySecret } from '../utils/api-key.util';
import { isIpAllowed } from '../utils/ip-matcher';

@Injectable()
export class ProjectApiKeyGuard implements CanActivate {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly config: AppConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();

    // Guard rule: Never grant access to /admin/* routes
    if (req.path.startsWith('/admin')) {
      throw new ForbiddenException('Project API keys cannot access admin routes');
    }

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
      throw new UnauthorizedException('Missing or malformed Bearer API key');
    }

    const parsed = parseApiKey(rawToken);
    if (!parsed) {
      throw new UnauthorizedException('Invalid API key format');
    }

    const { keyId, secret } = parsed;
    const project = await this.projectsService.findCachedAuthByApiKeyId(keyId);

    if (!project || !project.apiKeyHash) {
      throw new UnauthorizedException('Invalid or revoked API key');
    }

    const isSecretValid = verifyApiKeySecret(
      secret,
      project.apiKeyHash,
      this.config.apiKeyPepper,
    );

    if (!isSecretValid) {
      throw new UnauthorizedException('Invalid or revoked API key');
    }

    if (!project.enabled) {
      throw new ForbiddenException('Project is disabled');
    }

    const clientIp = req.ip || req.socket.remoteAddress || '';
    if (!isIpAllowed(clientIp, project.allowedIps)) {
      throw new ForbiddenException(
        `IP address ${clientIp} is not authorized for this project`,
      );
    }

    // Attach project payload to request
    (req as any).project = project;

    return true;
  }
}
