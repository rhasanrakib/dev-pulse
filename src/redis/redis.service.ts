import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';

@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis;
  private isFaultInjected = false;

  constructor(private readonly config: AppConfigService) {
    this.client = new Redis({
      host: this.config.redisHost,
      port: this.config.redisPort,
      password: this.config.redisPassword || undefined,
      db: this.config.redisDb,
      maxRetriesPerRequest: null,
      lazyConnect: false,
      retryStrategy: (times) => {
        const delay = Math.min(times * 200, 2000);
        return delay;
      },
    });

    this.client.on('error', (err) => {
      this.logger.error(`Redis connection error: ${err.message}`);
    });
  }

  onModuleInit() {
    // client already initialized in constructor
  }

  getClient(): Redis {
    return this.client;
  }

  setFaultInjected(fault: boolean) {
    this.isFaultInjected = fault;
  }

  isFaulty(): boolean {
    return this.isFaultInjected;
  }

  async ping(): Promise<string> {
    if (this.isFaultInjected) {
      throw new Error('Injected Redis fault');
    }
    return this.client.ping();
  }

  async isHealthy(): Promise<boolean> {
    try {
      const res = await this.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown() {
    if (this.client) {
      await this.client.quit().catch(() => this.client.disconnect());
    }
  }
}
