import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineFormStyles, mapFormStyle, previewBody, sampleFormStyles } from './form-styles';

describe('form styles wire shape (M8 P8, G18)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setSession(null);
  });

  it('maps a pdf template', () => {
    expect(
      mapFormStyle({
        id: 3,
        templateName: 'Standard',
        resource: 'SaleInvoice',
        default: 1,
        predefined: true,
        attributes: { showDueDate: false, primaryColor: '#112233' },
        companyLogoUri: 'https://files.example.com/logo.png',
      }),
    ).toEqual({
      id: '3',
      name: 'Standard',
      resource: 'SaleInvoice',
      isDefault: true,
      predefined: true,
      attributes: { showDueDate: false, primaryColor: '#112233' },
      logoUri: 'https://files.example.com/logo.png',
    });
  });

  it('sends the preview body in snake_case with style keys only', () => {
    expect(
      previewBody('SaleInvoice', {
        primaryColor: '#112233',
        secondaryColor: '',
        companyLogoKey: '',
        showDueDate: false,
        dueDateLabel: 'Pay by',
      }),
    ).toEqual({
      resource: 'SaleInvoice',
      attributes: { primary_color: '#112233', show_due_date: false, due_date_label: 'Pay by' },
    });
  });

  it('lists, creates, edits, makes default, deletes and previews through the engine', async () => {
    const calls = stubEngine((req) => {
      const u = new URL(req.url);
      const key = `${req.method} ${u.pathname}`;
      if (key === 'GET /api/pdf-templates')
        return {
          body: [
            { id: 1, template_name: 'Standard', resource: 'SaleInvoice', default: true, predefined: true },
            { id: 2, template_name: 'Bold', resource: 'SaleInvoice', default: false, predefined: false },
          ],
        };
      if (key === 'POST /api/pdf-templates') return { body: { id: 9 } };
      if (key === 'PUT /api/pdf-templates/2') return { body: { id: 2 } };
      if (key === 'PUT /api/pdf-templates/2/assign-default') return { body: { id: 2 } };
      if (key === 'DELETE /api/pdf-templates/2') return { body: { id: 2 } };
      return undefined;
    });
    const list = await engineFormStyles.list('SaleInvoice');
    expect(list.map((s) => [s.id, s.name, s.isDefault])).toEqual([
      ['1', 'Standard', true],
      ['2', 'Bold', false],
    ]);
    expect(
      await engineFormStyles.create({
        name: 'New',
        resource: 'SaleInvoice',
        attributes: { showTaxes: false },
      }),
    ).toBe('9');
    await engineFormStyles.update('2', { name: 'Bold', attributes: { showTaxes: true } });
    await engineFormStyles.makeDefault('2');
    await engineFormStyles.remove('2');
    expect(calls.map((c) => `${c.method} ${c.path}${c.search}`)).toEqual([
      'GET /api/pdf-templates?resource=SaleInvoice',
      'POST /api/pdf-templates',
      'PUT /api/pdf-templates/2',
      'PUT /api/pdf-templates/2/assign-default',
      'DELETE /api/pdf-templates/2',
    ]);
    expect(calls[1]!.body).toEqual({
      template_name: 'New',
      resource: 'SaleInvoice',
      attributes: { show_taxes: false },
    });
  });

  it('returns the preview HTML as text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html><body>Invoice</body></html>', { headers: { 'content-type': 'text/html' } }),
      ),
    );
    expect(await engineFormStyles.preview('SaleInvoice', { showDueDate: true })).toContain('Invoice');
  });

  it('keeps sample styles in memory with one default per form type', async () => {
    const all = await sampleFormStyles.list('SaleEstimate');
    expect(all.filter((s) => s.isDefault)).toHaveLength(1);
    const id = await sampleFormStyles.create({ name: 'Mine', resource: 'SaleEstimate', attributes: {} });
    await sampleFormStyles.makeDefault(id);
    const after = await sampleFormStyles.list('SaleEstimate');
    expect(after.filter((s) => s.isDefault).map((s) => s.id)).toEqual([id]);
    await sampleFormStyles.remove(id);
    expect((await sampleFormStyles.list('SaleEstimate')).filter((s) => s.isDefault)).toHaveLength(1);
    expect(await sampleFormStyles.preview('SaleEstimate', {})).toContain('<html');
  });
});
