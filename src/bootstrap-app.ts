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
import multer from 'multer';
import { MAX_ATTACHMENTS } from './common/constants/attachment-policy.constants';
import { RedisService } from './modules/redis/redis.service';
import { AppConfigService } from './modules/config/app-config.service';

export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);
  const redisService = app.get(RedisService);

  // Trust proxy configuration for req.ip
  app.set('trust proxy', config.trustProxy);

  // Emails carry base64 attachments, so only this route gets a large JSON
  // cap. Requests without a Project API key are refused before the body is
  // read, so the larger limit is not an unauthenticated memory sink.
  app.use(
    '/api/v1/emails',
    (req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!/^bearer\s+dr_live_\S+$/i.test(req.get('authorization') ?? '')) {
        return res.status(HttpStatus.UNAUTHORIZED).json({
          statusCode: HttpStatus.UNAUTHORIZED,
          error: 'Unauthorized',
          message: 'Missing or malformed Bearer API key',
        });
      }
      return next();
    },
    express.json({ limit: config.emailMaxBodyBytes }),
  );

  // Git push webhooks: keep the raw bytes, so the GitHub HMAC signature can
  // be checked over exactly what was sent. The global parsers below skip a
  // body that is already read.
  app.use('/api/v1/deploy-hooks', express.raw({ type: () => true, limit: '1mb' }));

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
          message: `Request body exceeds the maximum allowed limit of ${typeof err.limit === 'number' ? err.limit : config.notificationMaxBodyBytes} bytes`,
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
  // xterm.js for the browser terminal, served from the installed package (no CDN)
  app.useStaticAssets(path.join(process.cwd(), 'node_modules/@xterm/xterm/lib'), { prefix: '/vendor/xterm/' });
  app.useStaticAssets(path.join(process.cwd(), 'node_modules/@xterm/xterm/css'), { prefix: '/vendor/xterm/' });
  app.useStaticAssets(path.join(process.cwd(), 'node_modules/@xterm/addon-fit/lib'), { prefix: '/vendor/xterm-fit/' });
  // QR codes for device configs, drawn in the browser so the private key never leaves it
  app.useStaticAssets(path.join(process.cwd(), 'node_modules/qrcode-generator'), { prefix: '/vendor/qrcode/', index: false });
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

  // Compose email uploads (multipart). Parsed here, after the session and
  // before Nest's guards, so CsrfGuard can read `_csrf` from the body. Only
  // signed-in admins get parsed; everyone else falls through to the guards.
  const composeUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: MAX_ATTACHMENTS,
      fileSize: config.emailMaxAttachmentBytes,
      fields: 40,
      fieldSize: 1_100_000,
    },
  }).array('attachments', MAX_ATTACHMENTS);
  app.use(
    '/messages/email',
    (req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'POST' || !(req as any).session?.adminUser) return next();
      composeUpload(req, res, (err?: unknown) => {
        if (err) {
          (req as any).uploadError =
            err instanceof multer.MulterError
              ? err.code === 'LIMIT_FILE_SIZE'
                ? `An attachment is larger than ${config.emailMaxAttachmentBytes} bytes`
                : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
                  ? `At most ${MAX_ATTACHMENTS} attachments are allowed`
                  : 'The upload could not be read'
              : 'The upload could not be read';
          req.body = req.body ?? {};
        }
        next();
      });
    },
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
