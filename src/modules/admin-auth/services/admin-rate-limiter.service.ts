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

  private keyFor(bucket: string, id: string): string {
    const clean = id.toLowerCase().replace(/[^a-z0-9@:._+-]/g, '').slice(0, 260);
    return `${this.config.redisRateLimitPrefix}${bucket}:${clean}`;
  }

  /** Counts one try in `bucket` for `id`; true when over `limit` in the window. */
  async hit(bucket: string, id: string, limit: number, windowSeconds: number): Promise<boolean> {
    const client = this.redisService.getClient();
    const key = this.keyFor(bucket, id);
    const count = await client.incr(key);
    if (count === 1) await client.expire(key, windowSeconds);
    return count > limit;
  }

  async isOver(bucket: string, id: string, limit: number): Promise<boolean> {
    const current = await this.redisService.getClient().get(this.keyFor(bucket, id));
    return !!current && parseInt(current, 10) >= limit;
  }

  async clear(bucket: string, id: string): Promise<void> {
    await this.redisService.getClient().del(this.keyFor(bucket, id));
  }
}
