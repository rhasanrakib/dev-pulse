import 'dotenv/config';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import { RedisStore } from 'connect-redis';
import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';
import { RedisService } from './redis/redis.service';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(AppConfigService);
  const redisService = app.get(RedisService);

  // Trust proxy configuration
  app.set('trust proxy', config.trustProxy);

  // Helmet with strict CSP: default-src 'self', no inline scripts
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: config.isProduction ? [] : null,
        },
      },
    }),
  );

  // Static assets and EJS view engine
  app.useStaticAssets(path.join(process.cwd(), 'src/public'));
  app.setBaseViewsDir(path.join(process.cwd(), 'src/views'));
  app.setViewEngine('ejs');

  // Cookies and Redis-backed Express session
  app.use(cookieParser(config.sessionSecret));
  app.use(
    session({
      store: new RedisStore({
        client: redisService.getClient(),
        prefix: config.redisSessionPrefix,
      }),
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      name: 'connect.sid',
      cookie: {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'lax',
        maxAge: config.sessionMaxAgeMs,
      },
    }),
  );

  // Global DTO validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableShutdownHooks();

  await app.listen(config.port);
}

bootstrap().catch((err) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
