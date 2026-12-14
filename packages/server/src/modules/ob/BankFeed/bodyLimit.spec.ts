import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { BANK_FEED_JSON_LIMIT, applyBankFeedBodyLimit } from './bodyLimit';
import { MAX_FILE_BYTES } from './BankFeedImport.service';

@Controller()
class EchoController {
  @Post('ob/bank-feed/imports')
  importFile(@Body() body: { content: string }) {
    return { length: body.content.length };
  }

  @Post('ob/bank-feed/imports/preview')
  preview(@Body() body: { content: string }) {
    return { length: body.content.length };
  }

  @Post('other')
  other(@Body() body: { content: string }) {
    return { length: body.content.length };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

describe('C1 statement upload body limit', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(EchoModule, {
      rawBody: true,
      logger: false,
    });
    app.setGlobalPrefix('/api');
    applyBankFeedBodyLimit(app);
    await app.init();
  });

  afterAll(() => app.close());

  const body = (bytes: number) => ({ content: 'x'.repeat(bytes) });

  it('fits a 5 MB file under the route limit even if JSON escaping doubles it', () => {
    expect(BANK_FEED_JSON_LIMIT).toBeGreaterThan(MAX_FILE_BYTES * 2);
  });

  it('accepts a 1 MB statement on import and preview', async () => {
    for (const path of [
      '/api/ob/bank-feed/imports',
      '/api/ob/bank-feed/imports/preview',
    ]) {
      const res = await request(app.getHttpServer())
        .post(path)
        .send(body(1024 * 1024));
      expect(res.status).toBe(201);
      expect(res.body.length).toBe(1024 * 1024);
    }
  });

  it('accepts a full 5 MB statement', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ob/bank-feed/imports')
      .send(body(MAX_FILE_BYTES));
    expect(res.status).toBe(201);
  });

  it('accepts a 5 MB CSV whose escaping doubles the body (every character a quote)', async () => {
    const content = '"'.repeat(MAX_FILE_BYTES);
    const res = await request(app.getHttpServer())
      .post('/api/ob/bank-feed/imports')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ content }));
    expect(res.status).toBe(201);
    expect(res.body.length).toBe(MAX_FILE_BYTES);
  });

  it('still refuses a body over the route limit', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ob/bank-feed/imports')
      .send(body(BANK_FEED_JSON_LIMIT + 1024));
    expect(res.status).toBe(413);
  });

  it('still parses JSON on every other route', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/other')
      .send(body(10));
    expect(res.status).toBe(201);
    expect(res.body.length).toBe(10);
  });

  it('keeps the default limit on every other route', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/other')
      .send(body(1024 * 1024));
    expect(res.status).toBe(413);
  });
});
