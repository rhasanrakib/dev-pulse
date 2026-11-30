import { jest } from '@jest/globals';
import {
  ConfigCacheInvalidationError,
  ConfigCacheService,
} from './config-cache.service';

describe('ConfigCacheService', () => {
  let service: ConfigCacheService;
  let mockRedisClient: {
    get: jest.Mock<(...args: any[]) => Promise<string | null>>;
    set: jest.Mock<(...args: any[]) => Promise<string>>;
    del: jest.Mock<(...args: any[]) => Promise<number>>;
    scan: jest.Mock<(...args: any[]) => Promise<[string, string[]]>>;
    flushdb: jest.Mock;
    flushall: jest.Mock;
  };
  let mockRedisService: {
    getClient: jest.Mock;
    isFaulty: jest.Mock<() => boolean>;
  };
  let mockConfig: {
    redisCachePrefix: string;
    cacheTtlSensitiveSeconds: number;
    cacheTtlStandardSeconds: number;
  };

  beforeEach(() => {
    mockRedisClient = {
      get: jest.fn(async () => null),
      set: jest.fn(async () => 'OK'),
      del: jest.fn(async () => 1),
      scan: jest.fn(async () => ['0', []]),
      flushdb: jest.fn(),
      flushall: jest.fn(),
    };
    mockRedisService = {
      getClient: jest.fn(() => mockRedisClient),
      isFaulty: jest.fn(() => false),
    };
    mockConfig = {
      redisCachePrefix: 'devrelay:config:v1:',
      cacheTtlSensitiveSeconds: 60,
      cacheTtlStandardSeconds: 300,
    };

    service = new ConfigCacheService(
      mockRedisService as any,
      mockConfig as any,
    );
  });

  it('builds keys with the centralized prefix', () => {
    expect(service.buildKey('project', '123')).toBe(
      'devrelay:config:v1:project:123',
    );
  });

  it('returns cached value on hit without calling fetcher', async () => {
    mockRedisClient.get.mockResolvedValueOnce(
      JSON.stringify({ name: 'cached' }),
    );
    const fetcher = jest.fn(async () => ({ name: 'fresh' }));

    const result = await service.getOrSet('project:123', fetcher);

    expect(result).toEqual({ name: 'cached' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(mockRedisClient.get).toHaveBeenCalledWith(
      'devrelay:config:v1:project:123',
    );
  });

  it('calls fetcher on miss and stores in Redis with default standard TTL', async () => {
    const fetcher = jest.fn(async () => ({ name: 'fresh' }));

    const result = await service.getOrSet('project:123', fetcher);

    expect(result).toEqual({ name: 'fresh' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'devrelay:config:v1:project:123',
      JSON.stringify({ name: 'fresh' }),
      'EX',
      300,
    );
  });

  it('deduplicates concurrent cache misses with singleflight', async () => {
    let resolveFetch!: (val: { id: number }) => void;
    const fetcher = jest.fn(
      () =>
        new Promise<{ id: number }>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = service.getOrSet('project:single', fetcher, { ttlSeconds: 60 });
    const p2 = service.getOrSet('project:single', fetcher, { ttlSeconds: 60 });
    const p3 = service.getOrSet('project:single', fetcher, { ttlSeconds: 60 });

    // Wait a tick so singleflight initiates
    await new Promise((r) => setTimeout(r, 10));
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFetch({ id: 42 });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(r1).toEqual({ id: 42 });
    expect(r2).toEqual({ id: 42 });
    expect(r3).toEqual({ id: 42 });
    expect(mockRedisClient.set).toHaveBeenCalledTimes(1);
  });

  it('retries cache invalidation and succeeds if transient error clears', async () => {
    mockRedisClient.del
      .mockRejectedValueOnce(new Error('conn reset'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(1);

    await expect(service.invalidate('project:123')).resolves.toBeUndefined();
    expect(mockRedisClient.del).toHaveBeenCalledTimes(3);
  });

  it('throws ConfigCacheInvalidationError if all invalidation attempts fail', async () => {
    mockRedisClient.del.mockRejectedValue(new Error('redis down'));

    await expect(service.invalidate('project:123')).rejects.toThrow(
      ConfigCacheInvalidationError,
    );
    expect(mockRedisClient.del).toHaveBeenCalledTimes(4);
  });

  it('flushes only devrelay:config:v1:* keys via SCAN and DEL without FLUSHDB/FLUSHALL', async () => {
    mockRedisClient.scan
      .mockResolvedValueOnce([
        '15',
        ['devrelay:config:v1:a', 'devrelay:config:v1:b'],
      ])
      .mockResolvedValueOnce(['0', ['devrelay:config:v1:c']]);
    mockRedisClient.del.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

    const count = await service.flushConfigCache();

    expect(count).toBe(3);
    expect(mockRedisClient.scan).toHaveBeenCalledWith(
      '0',
      'MATCH',
      'devrelay:config:v1:*',
      'COUNT',
      100,
    );
    expect(mockRedisClient.del).toHaveBeenCalledWith(
      'devrelay:config:v1:a',
      'devrelay:config:v1:b',
    );
    expect(mockRedisClient.del).toHaveBeenCalledWith('devrelay:config:v1:c');
    expect(mockRedisClient.flushdb).not.toHaveBeenCalled();
    expect(mockRedisClient.flushall).not.toHaveBeenCalled();
  });
});
