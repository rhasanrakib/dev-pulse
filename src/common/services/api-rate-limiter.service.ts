import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { AppConfigService } from '../../config/app-config.service';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

@Injectable()
export class ApiRateLimiterService {
  private readonly prefix: string;

  constructor(
    private readonly redisService: RedisService,
    private readonly config: AppConfigService,
  ) {
    this.prefix = this.config.redisRateLimitPrefix.endsWith(':')
      ? this.config.redisRateLimitPrefix
      : `${this.config.redisRateLimitPrefix}:`;
  }

  private async consume(
    bucketKey: string,
    limit: number,
    windowSeconds: number = 60,
  ): Promise<RateLimitResult> {
    if (this.redisService.isFaulty()) {
      // If Redis is down, we allow the request to proceed (fail open for API rate limiting)
      return {
        allowed: true,
        limit,
        remaining: limit - 1,
        resetSeconds: windowSeconds,
      };
    }

    const client = this.redisService.getClient();

    // Redis script to atomically increment and set expiration on first access
    const luaScript = `
      local current = redis.call('INCR', KEYS[1])
      if current == 1 then
        redis.call('EXPIRE', KEYS[1], ARGV[1])
      end
      local ttl = redis.call('TTL', KEYS[1])
      return {current, ttl}
    `;

    const [current, ttl] = (await client.eval(
      luaScript,
      1,
      bucketKey,
      windowSeconds,
    )) as [number, number];

    const allowed = current <= limit;
    const remaining = Math.max(0, limit - current);
    const resetSeconds = ttl > 0 ? ttl : windowSeconds;

    return {
      allowed,
      limit,
      remaining,
      resetSeconds,
    };
  }

  async checkProjectRateLimit(projectId: string): Promise<RateLimitResult> {
    const key = `${this.prefix}project:${projectId}`;
    return this.consume(key, this.config.rateLimitProjectPerMinute, 60);
  }

  async checkUnauthRateLimit(clientIp: string): Promise<RateLimitResult> {
    const key = `${this.prefix}unauth:${clientIp}`;
    return this.consume(key, this.config.rateLimitUnauthPerMinute, 60);
  }

  async reset(keySuffix: string): Promise<void> {
    const client = this.redisService.getClient();
    const fullKey = keySuffix.startsWith(this.prefix)
      ? keySuffix
      : `${this.prefix}${keySuffix}`;
    await client.del(fullKey);
  }
}
