import { Controller, HttpCode, HttpException, HttpStatus, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ServicesService } from '../services/services.service';
import { DeploymentsService } from './deployments.service';
import { ApiRateLimiterService } from '../shared/services/api-rate-limiter.service';
import { hookEvent, hookProvider, parsePush, touchesWatchPaths, verifyHook } from '../../common/methods/git-push-event';

/**
 * Git push webhooks (GitHub or GitLab). The raw body is kept by a parser in
 * bootstrap-app so the GitHub signature can be checked. A push to the
 * Service's branch queues a deployment of that commit.
 */
@Controller('api/v1/deploy-hooks')
export class DeployHooksController {
  constructor(
    private readonly services: ServicesService,
    private readonly deployments: DeploymentsService,
    private readonly rateLimiter: ApiRateLimiterService,
  ) {}

  @Post(':hookId')
  @HttpCode(HttpStatus.ACCEPTED)
  async receive(@Param('hookId') hookId: string, @Req() req: Request) {
    const limit = await this.rateLimiter.checkUnauthRateLimit(req.ip ?? 'unknown');
    if (!limit.allowed) throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);

    const service = await this.services.findByWebhookId(hookId);
    if (!service || !service.webhook?.enabled) throw new HttpException('Unknown hook', HttpStatus.NOT_FOUND);

    const raw = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
    const headers = req.headers as Record<string, string | string[] | undefined>;
    const provider = hookProvider(headers);
    const secret = this.services.webhookSecret(service);
    if (!provider || !secret || !verifyHook(provider, headers, raw, secret)) {
      throw new HttpException('Invalid signature', HttpStatus.UNAUTHORIZED);
    }

    const event = hookEvent(provider, headers);
    if (event === 'ping') return { status: 'ok', message: 'pong' };
    if (event !== 'push') return { status: 'skipped', reason: 'event', message: `Ignored "${event}" event; only pushes deploy` };

    let body: unknown;
    try {
      const text = raw.toString('utf8');
      // GitHub can also send application/x-www-form-urlencoded with a `payload` field
      body = /^payload=/.test(text) ? JSON.parse(new URLSearchParams(text).get('payload') ?? '') : JSON.parse(text);
    } catch {
      throw new HttpException('Body is not valid JSON', HttpStatus.BAD_REQUEST);
    }
    const push = parsePush(provider, body);
    if (!push) return { status: 'skipped', reason: 'ref', message: 'Not a branch push' };
    if (push.deleted) return { status: 'skipped', reason: 'deleted', message: 'Branch deleted' };
    if (push.branch !== service.repo.branch) {
      return { status: 'skipped', reason: 'branch', message: `Push to ${push.branch}; this Service deploys ${service.repo.branch}` };
    }
    if (!touchesWatchPaths(push.files, service.webhook.watchPaths ?? [])) {
      return { status: 'skipped', reason: 'paths', message: 'No watched path changed' };
    }

    const queued = await this.deployments.deploy(service._id.toString(), push.author || 'git push', 'webhook', {
      sha: push.sha,
      message: push.message,
      author: push.author,
    });
    return { status: 'queued', deploymentId: queued.id, merged: queued.merged };
  }
}
