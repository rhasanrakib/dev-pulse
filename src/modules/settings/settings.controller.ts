import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';
import { Area } from '../../common/decorators/area.decorator';
import { errorText, redirectWithSession, setFlash } from '../../common/methods/admin-page';
import { AccountMailService } from '../users/services/account-mail.service';
import { testEmail } from '../users/account-mail.templates';
import { IntegrationsService } from '../integrations/integrations.service';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ConfigCacheService } from '../cache/config-cache.service';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';

@Controller('admin/settings')
@UseGuards(AdminAuthGuard, CsrfGuard)
@Area('admin')
export class SettingsController {
  constructor(
    @InjectConnection() private readonly mongoConnection: Connection,
    private readonly redisService: RedisService,
    private readonly config: AppConfigService,
    private readonly configCache: ConfigCacheService,
    private readonly accountMail: AccountMailService,
    private readonly integrations: IntegrationsService,
  ) {}

  @Get()
  async getSettings(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    const flash = session?.flash || {};
    if (session) {
      delete session.flash;
    }

    const isMongoUp = this.mongoConnection.readyState === 1;
    const isRedisUp = await this.redisService.isHealthy();

    return res.render('admin/settings', {
      title: 'Settings — Dev Pulse',
      activeNav: 'settings',
      adminUser: session?.adminUser,
      flash,
      csrfToken: session?.csrfToken,
      accountMail: await this.accountMail.state(),
      emailIntegrations: (await this.integrations.findAll()).filter((i) => i.provider === 'smtp'),
      health: {
        mongodb: isMongoUp ? 'up' : 'down',
        redis: isRedisUp ? 'up' : 'down',
      },
      runtimeConfig: {
        cacheTtlSensitiveSeconds: this.config.cacheTtlSensitiveSeconds,
        cacheTtlStandardSeconds: this.config.cacheTtlStandardSeconds,
        queueConcurrency: this.config.queueConcurrency,
        providerTimeoutMs: this.config.providerTimeoutMs,
        notificationMaxBodyBytes: this.config.notificationMaxBodyBytes,
        rateLimitProjectPerMinute: this.config.rateLimitProjectPerMinute,
        rateLimitUnauthPerMinute: this.config.rateLimitUnauthPerMinute,
        rateLimitLoginPer15Min: this.config.rateLimitLoginPer15Min,
        redisCachePrefix: this.config.redisCachePrefix,
        allowCustomWebhookHosts: this.config.allowCustomWebhookHosts,
      },
    });
  }

  @Post('account-email')
  async accountEmail(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const id = typeof body.integrationId === 'string' && body.integrationId ? body.integrationId : null;
    try {
      await this.accountMail.setIntegration(id);
      setFlash(req, { success: id ? 'Invitations and password resets will be sent by email.' : 'Account email turned off: invitation and reset links are shown for you to send.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The choice could not be saved') });
    }
    return redirectWithSession(req, res, '/admin/settings#account-email');
  }

  @Post('account-email/test')
  async accountEmailTest(@Req() req: Request, @Res() res: Response) {
    const me = (req as any).currentUser as CurrentUser;
    if (!me.email) {
      setFlash(req, { error: 'Add an email to your account first' });
    } else {
      const problem = await this.accountMail.send(me.email, testEmail(), `test for user ${me.id}`);
      setFlash(req, problem ? { error: problem } : { success: `Test email sent to ${me.email}.` });
    }
    return redirectWithSession(req, res, '/admin/settings#account-email');
  }

  @Post('flush-cache')
  async flushCache(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    try {
      const deletedCount = await this.configCache.flushConfigCache();
      session.flash = {
        success: `Config cache flushed successfully (${deletedCount} key${deletedCount === 1 ? '' : 's'} deleted).`,
      };
    } catch (err) {
      session.flash = {
        error: `Failed to flush config cache: ${(err as Error).message}`,
      };
    }
    return res.redirect('/admin/settings');
  }
}
