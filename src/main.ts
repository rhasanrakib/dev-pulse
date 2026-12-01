import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './modules/app.module';
import { configureApp } from './bootstrap-app';
import { Logger } from '@nestjs/common';
import { AppConfigService } from './modules/config/app-config.service';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  configureApp(app);

  const config = app.get(AppConfigService);
  const port = config.port || 3000;
  await app.listen(config.port);
  logger.log(`Application is running on: http://localhost:${port}`);

}

bootstrap().catch((err) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
