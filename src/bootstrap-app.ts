import path from 'node:path';
import {
  HttpStatus,
  PayloadTooLargeException,
  ValidationPipe,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import { RedisStore } from 'connect-redis';
import { RedisService } from './modules/redis/redis.service';
import { AppConfigService } from './modules/config/app-config.service';

export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);
  const redisService = app.get(RedisService);

  // Trust proxy configuration for req.ip
  app.set('trust proxy', config.trustProxy);

  // Enforce JSON payload byte cap & URL-encoded form parsing
  app.use(
    express.json({
      limit: config.notificationMaxBodyBytes,
    }),
  );
  app.use(express.urlencoded({ extended: true }));

  // Convert body-parser PayloadTooLargeError (413) into clean JSON if needed
  app.use(
    (
      err: any,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err && (err.type === 'entity.too.large' || err.status === 413)) {
        return res.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
          statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
          error: 'Payload Too Large',
          message: `Request body exceeds the maximum allowed limit of ${config.notificationMaxBodyBytes} bytes`,
        });
      }
      return next(err);
    },
  );

  // Helmet with strict CSP: default-src 'self', no inline scripts/styles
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
}

export { PayloadTooLargeException };
