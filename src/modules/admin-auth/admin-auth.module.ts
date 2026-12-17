import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AdminForbiddenFilter } from './admin-forbidden.filter';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminUser, AdminUserSchema } from './schemas/admin-user.schema';
import { AdminAuthService } from './services/admin-auth.service';
import { AdminBootstrapService } from './services/admin-bootstrap.service';
import { AdminRateLimiterService } from './services/admin-rate-limiter.service';
import { TwoFactorService } from './services/two-factor.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthGuard } from './guards/admin-auth.guard';
import { CsrfGuard } from './guards/csrf.guard';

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
    TwoFactorService,
    AdminAuthGuard,
    CsrfGuard,
    { provide: APP_FILTER, useClass: AdminForbiddenFilter },
  ],
  exports: [
    MongooseModule,
    AdminAuthService,
    AdminBootstrapService,
    AdminRateLimiterService,
    TwoFactorService,
    AdminAuthGuard,
    CsrfGuard,
  ],
})
export class AdminAuthModule {}
