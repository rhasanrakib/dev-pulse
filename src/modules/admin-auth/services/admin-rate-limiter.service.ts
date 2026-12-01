import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { AppConfigService } from '../../config/app-config.service';

@Injectable()
export class AdminRateLimiterService {
  constructor(
    private readonly redisService: RedisService,
    private readonly config: AppConfigService,
  ) {}

  private getKey(ip: string): string {
    const cleanIp = ip.replace(/[^a-zA-Z0-9:._-]/g, '');
    return `${this.config.redisRateLimitPrefix}login:${cleanIp}`;
  }

  async isRateLimited(ip: string): Promise<boolean> {
    const key = this.getKey(ip);
    const client = this.redisService.getClient();
    const current = await client.get(key);
    if (!current) {
      return false;
    }
    return parseInt(current, 10) >= this.config.rateLimitLoginPer15Min;
  }

  async recordAttempt(ip: string): Promise<number> {
    const key = this.getKey(ip);
    const client = this.redisService.getClient();
    const count = await client.incr(key);
    if (count === 1) {
      // 15 minutes window
      await client.expire(key, 15 * 60);
    }
    return count;
  }

  async reset(ip: string): Promise<void> {
    const key = this.getKey(ip);
    const client = this.redisService.getClient();
    await client.del(key);
  }
}
