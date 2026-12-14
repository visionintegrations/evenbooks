import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { ChromiumlyTenancy } from '@/modules/ChromiumlyTenancy/ChromiumlyTenancy.service';

/**
 * Evenbooks: user text in exports is written as plain text, in both spreadsheet (CSV) and
 * PDF output.
 */
describe('Export output escaping (e2e)', () => {
  const auth = (r: request.Test) =>
    r
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader);

  it('escapes a customer name that starts with = in the CSV export', async () => {
    const tag = `${Date.now()}${faker.string.alphanumeric(4)}`;
    const displayName = `=1+1 ${tag}`;
    await auth(request(app.getHttpServer()).post('/customers'))
      .send({
        customerType: 'business',
        currencyCode: 'USD',
        displayName,
      })
      .expect(201);

    const res = await auth(request(app.getHttpServer()).get('/export'))
      .query({ resource: 'customers' })
      .set('Accept', 'application/csv')
      .buffer(true)
      .parse((r, cb) => {
        let data = '';
        r.setEncoding('utf8');
        r.on('data', (chunk) => (data += chunk));
        r.on('end', () => cb(null, data));
      })
      .expect(200);

    const csv = String(res.body);
    const line = csv.split(/\r?\n/).find((l) => l.includes(tag));
    expect(line).toBeDefined();
    expect(line).toContain(`'=1+1 ${tag}`);
    // No cell of that row starts with a bare formula character.
    expect(line).not.toMatch(/(^|,)"?=/);
  });

  it('renders an account name with markup as text in the PDF export HTML', async () => {
    const convertHtmlContent = jest
      .spyOn(ChromiumlyTenancy.prototype, 'convertHtmlContent')
      .mockResolvedValue(Buffer.from('%PDF-1.4'));
    try {
      const tag = `${Date.now()}${faker.string.alphanumeric(4)}`;
      await auth(request(app.getHttpServer()).post('/accounts'))
        .send({
          name: `<iframe src="https://example.invalid/${tag}"></iframe>`,
          accountType: 'cash',
          code: faker.string.alphanumeric({ length: 6 }).toUpperCase(),
        })
        .expect(201);

      await auth(request(app.getHttpServer()).get('/export'))
        .query({ resource: 'accounts' })
        .set('Accept', 'application/pdf')
        .expect(200);

      expect(convertHtmlContent).toHaveBeenCalled();
      const html = String(convertHtmlContent.mock.calls.at(-1)[0]);
      expect(html).toContain(tag);
      expect(html).not.toContain(
        `<iframe src="https://example.invalid/${tag}"`,
      );
      expect(html).toContain('&lt;iframe');
    } finally {
      convertHtmlContent.mockRestore();
    }
  });
});
