import './instrument'; // New Relic must load before Nest and every app module
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ClsMiddleware } from 'nestjs-cls';
import * as path from 'path';
import './utils/moment-mysql';
import { AppModule } from './modules/App/App.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import { applyBankFeedBodyLimit } from './modules/ob/BankFeed/bodyLimit';
import {
  parseTrustProxy,
  securityHeadersMiddleware,
} from './modules/ob/common/httpHardening';

global.__public_dirname = path.join(__dirname, '..', 'public');
global.__static_dirname = path.join(__dirname, '../static');
global.__views_dirname = path.join(global.__static_dirname, '/views');
global.__images_dirname = path.join(global.__static_dirname, '/images');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  app.set('query parser', 'extended');
  app.setGlobalPrefix('/api');

  // Evenbooks: trust only the configured proxy hops for the client address (rate limits, audit).
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);

  // create and mount the middleware manually here
  app.use(new ClsMiddleware({}).use);

  // Evenbooks C1: larger JSON limit for statement uploads only (before Nest's global parsers).
  applyBankFeedBodyLimit(app);

  const config = new DocumentBuilder()
    .setTitle('Evenbooks')
    .setDescription('Financial accounting software')
    .setVersion('1.0')
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('swagger', app, documentFactory);

  // Evenbooks: Node closes idle connections after 5 s, but Envoy reuses them for longer and answers 503 when it
  // picks one Node just closed. Keep them open longer than Envoy's 60 s upstream idle timeout.
  const server = app.getHttpServer();
  server.keepAliveTimeout = 75_000;
  server.headersTimeout = 80_000;

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
