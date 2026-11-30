import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminUser, AdminUserSchema } from './schemas/admin-user.schema';
import { AdminAuthService } from './admin-auth.service';
import { AdminBootstrapService } from './admin-bootstrap.service';
import { AdminRateLimiterService } from './admin-rate-limiter.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthGuard } from './admin-auth.guard';
import { CsrfGuard } from './csrf.guard';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AdminUser.name, schema: AdminUserSchema },
    ]),
  ],
  controllers: [AdminAuthController],
  providers: [
    AdminAuthService,
    AdminBootstrapService,
    AdminRateLimiterService,
    AdminAuthGuard,
    CsrfGuard,
  ],
  exports: [
    AdminAuthService,
    AdminBootstrapService,
    AdminRateLimiterService,
    AdminAuthGuard,
    CsrfGuard,
  ],
})
export class AdminAuthModule {}
