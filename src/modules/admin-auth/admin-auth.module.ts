import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminUser, AdminUserSchema } from './schemas/admin-user.schema';
import { AdminAuthService } from './services/admin-auth.service';
import { AdminBootstrapService } from './services/admin-bootstrap.service';
import { AdminRateLimiterService } from './services/admin-rate-limiter.service';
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
