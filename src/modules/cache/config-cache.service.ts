import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { AppConfigService } from '../config/app-config.service';
import type { GetOrSetOptions } from './interfaces/get-or-set-options.interface';

export class ConfigCacheInvalidationError extends Error {
  public readonly isPartialFailure = true;

  constructor(
    public readonly key: string,
    public readonly cause: Error,
  ) {
    super(
      `Failed to invalidate cache for key "${key}" after retries: ${cause.message}`,
    );
    this.name = 'ConfigCacheInvalidationError';
  }
}

@Injectable()
export class ConfigCacheService {
  private readonly logger = new Logger(ConfigCacheService.name);
  private readonly singleflightMap = new Map<string, Promise<any>>();
  private readonly prefix: string;

  constructor(
    private readonly redisService: RedisService,
    private readonly config: AppConfigService,
  ) {
    this.prefix = this.config.redisCachePrefix.endsWith(':')
      ? this.config.redisCachePrefix
      : `${this.config.redisCachePrefix}:`;
  }

  get sensitiveTtl(): number {
    return this.config.cacheTtlSensitiveSeconds;
  }

  get standardTtl(): number {
    return this.config.cacheTtlStandardSeconds;
  }

  buildKey(entity: string, ...parts: string[]): string {
    const suffix = [entity, ...parts].filter(Boolean).join(':');
    return `${this.prefix}${suffix}`;
  }

  private normalizeKey(key: string): string {
    return key.startsWith(this.prefix) ? key : `${this.prefix}${key}`;
  }

  async get<T>(key: string): Promise<T | null> {
    if (this.redisService.isFaulty()) {
      throw new Error('Injected Redis fault');
    }
    const fullKey = this.normalizeKey(key);
    const client = this.redisService.getClient();
    const raw = await client.get(fullKey);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  /** Batch read with a single MGET; entries are null on miss. */
  async getMany<T>(keys: string[]): Promise<(T | null)[]> {
    if (keys.length === 0) return [];
    if (this.redisService.isFaulty()) {
      throw new Error('Injected Redis fault');
    }
    const raws = await this.redisService
      .getClient()
      .mget(...keys.map((k) => this.normalizeKey(k)));
    return raws.map((raw) => {
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    });
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    if (this.redisService.isFaulty()) {
      throw new Error('Injected Redis fault');
    }
    const fullKey = this.normalizeKey(key);
    const client = this.redisService.getClient();
    const ttl = ttlSeconds ?? this.standardTtl;
    const serialized = JSON.stringify(value);
    await client.set(fullKey, serialized, 'EX', ttl);
  }

  async getOrSet<T>(
    key: string,
    fetchFn: () => Promise<T>,
    optionsOrTtl?: number | GetOrSetOptions,
  ): Promise<T> {
    const fullKey = this.normalizeKey(key);
    const ttlSeconds =
      typeof optionsOrTtl === 'number'
        ? optionsOrTtl
        : optionsOrTtl?.ttlSeconds;
    const cacheNull =
      typeof optionsOrTtl === 'object' && optionsOrTtl?.cacheNull === true;

    // 1. Check cache first
    const cached = await this.get<T>(fullKey);
    if (cached !== null) {
      return cached;
    }

    // 2. Singleflight miss deduplication in-process
    if (this.singleflightMap.has(fullKey)) {
      return this.singleflightMap.get(fullKey) as Promise<T>;
    }

    const fetchPromise = (async () => {
      try {
        const fresh = await fetchFn();
        if (fresh !== undefined && (fresh !== null || cacheNull)) {
          await this.set(fullKey, fresh, ttlSeconds);
        }
        return fresh;
      } finally {
        this.singleflightMap.delete(fullKey);
      }
    })();

    this.singleflightMap.set(fullKey, fetchPromise);
    return fetchPromise;
  }

  async invalidate(key: string): Promise<void> {
    const fullKey = this.normalizeKey(key);
    const maxRetries = 3;
    let lastError: Error | null = null;

    // 1 initial attempt + up to 3 retries = 4 attempts total
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (this.redisService.isFaulty()) {
          throw new Error('Injected Redis fault');
        }
        const client = this.redisService.getClient();
        await client.del(fullKey);
        return;
      } catch (err: any) {
        lastError = err;
        this.logger.warn(
          `Cache invalidation attempt ${attempt + 1}/${maxRetries + 1} failed for key "${fullKey}": ${err.message}`,
        );
        if (attempt < maxRetries) {
          await new Promise((resolve) =>
            setTimeout(resolve, (attempt + 1) * 40),
          );
        }
      }
    }

    throw new ConfigCacheInvalidationError(
      fullKey,
      lastError || new Error('Unknown Redis error'),
    );
  }

  async invalidateMany(keys: string[]): Promise<void> {
    for (const key of keys) {
      await this.invalidate(key);
    }
  }

  async flushConfigCache(): Promise<number> {
    if (this.redisService.isFaulty()) {
      throw new Error('Injected Redis fault');
    }
    const client = this.redisService.getClient();
    const matchPattern = `${this.prefix}*`;
    let cursor = '0';
    let totalDeleted = 0;

    do {
      const [nextCursor, keys] = await client.scan(
        cursor,
        'MATCH',
        matchPattern,
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        const deleted = await client.del(...keys);
        totalDeleted += deleted;
      }
    } while (cursor !== '0');

    return totalDeleted;
  }
}
