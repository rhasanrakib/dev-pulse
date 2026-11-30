import { jest } from '@jest/globals';
import { AdminRateLimiterService } from './admin-rate-limiter.service';

describe('AdminRateLimiterService', () => {
  let service: AdminRateLimiterService;
  let mockRedisClient: any;
  let mockRedisService: any;
  let mockConfig: any;

  beforeEach(() => {
    const store = new Map<string, string>();
    mockRedisClient = {
      get: jest.fn().mockImplementation((key: any) => Promise.resolve(store.get(key) || null)),
      incr: jest.fn().mockImplementation((key: any) => {
        const val = (parseInt(store.get(key) || '0', 10) + 1).toString();
        store.set(key, val);
        return Promise.resolve(parseInt(val, 10));
      }),
      expire: jest.fn(() => Promise.resolve(1)),
      del: jest.fn().mockImplementation((key: any) => {
        store.delete(key);
        return Promise.resolve(1);
      }),
    };

    mockRedisService = {
      getClient: () => mockRedisClient,
    };

    mockConfig = {
      redisRateLimitPrefix: 'devrelay:ratelimit:',
      rateLimitLoginPer15Min: 3,
    };

    service = new AdminRateLimiterService(mockRedisService, mockConfig);
  });

  it('allows attempts when under limit', async () => {
    expect(await service.isRateLimited('192.168.1.1')).toBe(false);

    await service.recordAttempt('192.168.1.1');
    await service.recordAttempt('192.168.1.1');

    expect(await service.isRateLimited('192.168.1.1')).toBe(false);
  });

  it('blocks attempts when reaching limit', async () => {
    await service.recordAttempt('192.168.1.1');
    await service.recordAttempt('192.168.1.1');
    await service.recordAttempt('192.168.1.1');

    expect(await service.isRateLimited('192.168.1.1')).toBe(true);
  });

  it('resets attempts on successful reset call', async () => {
    await service.recordAttempt('192.168.1.1');
    await service.recordAttempt('192.168.1.1');
    await service.recordAttempt('192.168.1.1');

    expect(await service.isRateLimited('192.168.1.1')).toBe(true);

    await service.reset('192.168.1.1');
    expect(await service.isRateLimited('192.168.1.1')).toBe(false);
  });
});
