import { Controller, Get, Res, HttpStatus } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import type { Connection } from 'mongoose';
import { Response } from 'express';
import { RedisService } from '../redis/redis.service';

@Controller('api/health')
export class HealthController {
  constructor(
    @InjectConnection() private readonly mongoConnection: Connection,
    private readonly redisService: RedisService,
  ) {}

  @Get()
  async checkHealth(@Res() res: Response) {
    const isMongoUp = this.mongoConnection.readyState === 1;
    const isRedisUp = await this.redisService.isHealthy();

    const isHealthy = isMongoUp && isRedisUp;

    const payload = {
      status: isHealthy ? 'ok' : 'degraded',
      services: {
        mongodb: isMongoUp ? 'up' : 'down',
        redis: isRedisUp ? 'up' : 'down',
      },
    };

    return res
      .status(isHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json(payload);
  }
}
