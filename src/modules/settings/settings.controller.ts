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
import { AdminAuthService } from '../admin-auth/services/admin-auth.service';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ConfigCacheService } from '../cache/config-cache.service';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';

@Controller('admin/settings')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class SettingsController {
  constructor(
    @InjectConnection() private readonly mongoConnection: Connection,
    private readonly redisService: RedisService,
    private readonly config: AppConfigService,
    private readonly configCache: ConfigCacheService,
    private readonly authService: AdminAuthService,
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

  @Post('password')
  async changePassword(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Record<string, string>,
  ) {
    const session = (req as any).session;
    const { currentPassword, newPassword, confirmPassword } = body;

    if (!currentPassword || !newPassword || !confirmPassword) {
      session.flash = { error: 'All password fields are required.' };
      return res.redirect('/admin/settings');
    }

    if (newPassword !== confirmPassword) {
      session.flash = {
        error: 'New password and confirmation do not match.',
      };
      return res.redirect('/admin/settings');
    }

    if (newPassword.length < 8) {
      session.flash = {
        error: 'New password must be at least 8 characters long.',
      };
      return res.redirect('/admin/settings');
    }

    const updated = await this.authService.changePassword(
      session.adminUser.username,
      currentPassword,
      newPassword,
    );

    if (!updated) {
      session.flash = { error: 'Current password is incorrect.' };
      return res.redirect('/admin/settings');
    }

    session.flash = { success: 'Admin password updated successfully.' };
    return res.redirect('/admin/settings');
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
