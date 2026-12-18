import 'dotenv/config';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getConnectionToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import type { Connection } from 'mongoose';
import { AppModule } from '../src/modules/app.module';
import { RedisService } from '../src/modules/redis/redis.service';

describe('HealthController (e2e)', () => {
  let app: INestApplication;
  let redisService: RedisService;
  let mongoConnection: Connection;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.enableShutdownHooks();
    await app.init();

    redisService = app.get(RedisService);
    mongoConnection = app.get(getConnectionToken());
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  afterEach(() => {
    redisService.setFaultInjected(false);
  });

  it('GET /api/health returns 200 and status ok when both MongoDB and Redis are reachable', async () => {
    const res = await request(app.getHttpServer()).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      services: {
        mongodb: 'up',
        redis: 'up',
      },
    });

    // Verify no sensitive config or secrets are leaked
    const jsonStr = JSON.stringify(res.body);
    expect(jsonStr).not.toContain('password');
    expect(jsonStr).not.toContain('secret');
    expect(jsonStr).not.toContain('token');
    expect(jsonStr).not.toContain('key');
  });

  it('GET /api/health returns 503 and degraded status when Redis is unavailable', async () => {
    redisService.setFaultInjected(true);

    const res = await request(app.getHttpServer()).get('/api/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'degraded',
      services: {
        mongodb: 'up',
        redis: 'down',
      },
    });
  });

  it('GET /api/health returns 503 and degraded status when MongoDB is not connected', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      mongoConnection,
      'readyState',
    ) || {
      value: mongoConnection.readyState,
      writable: true,
      configurable: true,
    };

    Object.defineProperty(mongoConnection, 'readyState', {
      value: 0,
      writable: true,
      configurable: true,
    });

    try {
      const res = await request(app.getHttpServer()).get('/api/health');

      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'degraded',
        services: {
          mongodb: 'down',
          redis: 'up',
        },
      });
    } finally {
      Object.defineProperty(mongoConnection, 'readyState', originalDescriptor);
    }
  });
});
