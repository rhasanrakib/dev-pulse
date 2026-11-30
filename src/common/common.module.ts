import { Global, Module } from '@nestjs/common';
import { ApiRateLimiterService } from './services/api-rate-limiter.service';
import { ApiRateLimitGuard } from './guards/api-rate-limit.guard';

@Global()
@Module({
  providers: [ApiRateLimiterService, ApiRateLimitGuard],
  exports: [ApiRateLimiterService, ApiRateLimitGuard],
})
export class CommonModule {}
