import {
  CanActivate,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/**
 * Fails closed with 503 before any auth/cache work when Redis is not
 * connected: DevRelay must never claim a Notification was accepted when it
 * cannot be queued, and never falls back to MongoDB for config lookups.
 */
@Injectable()
export class RedisAvailableGuard implements CanActivate {
  constructor(private readonly redis: RedisService) {}

  canActivate(): boolean {
    if (this.redis.isFaulty() || this.redis.getClient().status !== 'ready') {
      throw new ServiceUnavailableException(
        'Notification queue is temporarily unavailable',
      );
    }
    return true;
  }
}
