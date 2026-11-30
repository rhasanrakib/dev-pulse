import { jest } from '@jest/globals';
import { ApiRateLimiterService } from './api-rate-limiter.service';

describe('ApiRateLimiterService', () => {
  let service: ApiRateLimiterService;
  let mockRedisClient: {
    eval: jest.Mock<(...args: any[]) => Promise<[number, number]>>;
    del: jest.Mock;
  };
  let mockRedisService: {
    getClient: jest.Mock;
    isFaulty: jest.Mock<() => boolean>;
  };
  let mockConfig: {
    redisRateLimitPrefix: string;
    rateLimitProjectPerMinute: number;
    rateLimitUnauthPerMinute: number;
  };

  beforeEach(() => {
    mockRedisClient = {
      eval: jest.fn(async () => [1, 60] as [number, number]),
      del: jest.fn(async () => 1),
    };
    mockRedisService = {
      getClient: jest.fn(() => mockRedisClient),
      isFaulty: jest.fn(() => false),
    };
    mockConfig = {
      redisRateLimitPrefix: 'devrelay:ratelimit:',
      rateLimitProjectPerMinute: 120,
      rateLimitUnauthPerMinute: 60,
    };

    service = new ApiRateLimiterService(
      mockRedisService as any,
      mockConfig as any,
    );
  });

  it('allows project request within limit (120 req / 60s)', async () => {
    mockRedisClient.eval.mockResolvedValueOnce([10, 55]);

    const result = await service.checkProjectRateLimit('proj_123');

    expect(result.allowed).toBe(true);
    expect(result.limit).toBe(120);
    expect(result.remaining).toBe(110);
    expect(result.resetSeconds).toBe(55);
  });

  it('rejects project request when rate limit exceeded (> 120)', async () => {
    mockRedisClient.eval.mockResolvedValueOnce([121, 30]);

    const result = await service.checkProjectRateLimit('proj_123');

    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.resetSeconds).toBe(30);
  });

  it('enforces unauthenticated rate limit per IP (60 req / 60s)', async () => {
    mockRedisClient.eval.mockResolvedValueOnce([61, 45]);

    const result = await service.checkUnauthRateLimit('192.168.1.1');

    expect(result.allowed).toBe(false);
    expect(result.limit).toBe(60);
    expect(result.remaining).toBe(0);
  });
});
