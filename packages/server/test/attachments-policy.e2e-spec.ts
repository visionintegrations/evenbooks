import request = require('supertest');
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

const MB = 1024 * 1024;

const upload = (file: Buffer, filename: string, contentType: string) =>
  request(app.getHttpServer())
    .post('/attachments')
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader)
    .attach('file', file, { filename, contentType });

describe('Attachments upload and download rules (e2e)', () => {
  it('refuses a file over the 20 MB cap with 413', async () => {
    const res = await upload(
      Buffer.alloc(21 * MB, 0x41),
      'large.pdf',
      'application/pdf',
    );
    expect(res.status).toBe(413);
    expect(JSON.stringify(res.body)).toMatch(/20 MB/);
  });

  it('refuses a file type outside the allowlist with 400', async () => {
    const res = await upload(
      Buffer.from('<p>hello</p>'),
      'page.html',
      'text/html',
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('ATTACHMENT_TYPE_NOT_ALLOWED');
  });

  it('refuses a file whose extension and declared type disagree', async () => {
    const res = await upload(
      Buffer.from('<p>hello</p>'),
      'page.pdf',
      'text/html',
    );
    expect(res.status).toBe(400);
  });

  it('stores an allowed file privately and serves it as a download', async () => {
    const content = 'attachment policy e2e content';
    const res = await upload(
      Buffer.from(content),
      'Résumé final (1).txt',
      'text/plain',
    );
    expect(res.status).toBe(200);
    const key: string = res.body?.data?.key;
    expect(key).toBeTruthy();

    const download = await request(app.getHttpServer())
      .get(`/attachments/${encodeURIComponent(key)}`)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(download.status).toBe(200);
    expect(download.headers['content-disposition']).toBe(
      `attachment; filename="R_sum_ final (1).txt"; filename*=UTF-8''R%C3%A9sum%C3%A9%20final%20%281%29.txt`,
    );
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect((download.body as Buffer).toString('utf8')).toBe(content);

    const presigned = await request(app.getHttpServer())
      .get(`/attachments/${encodeURIComponent(key)}/presigned-url`)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .expect(200);
    // The engine's JSON is snake_case on the wire.
    const url = new URL(presigned.body.presigned_url);
    expect(url.searchParams.get('response-content-disposition')).toBe(
      `attachment; filename="R_sum_ final (1).txt"; filename*=UTF-8''R%C3%A9sum%C3%A9%20final%20%281%29.txt`,
    );

    // The object is private: an unsigned request to the storage is refused,
    // while the signed URL still serves it.
    const unsigned = new URL(url.toString());
    unsigned.search = '';
    const direct = await fetch(unsigned.toString());
    expect(direct.status).toBe(403);
    const signed = await fetch(url.toString());
    expect(signed.status).toBe(200);
    expect(await signed.text()).toBe(content);
  });
});
