import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { draftFromState, mailBody, sendApi } from './send';

describe('send and print wire shape (M8 P3)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('maps the engine mail state to a draft and back, per form kind', () => {
    const d = draftFromState('invoice', {
      to: ['ar@pine.example'],
      subject: 'Invoice 1001',
      message: 'Hi',
      attachInvoice: false,
    });
    expect(d).toEqual({
      to: ['ar@pine.example'],
      cc: [],
      subject: 'Invoice 1001',
      message: 'Hi',
      attachPdf: false,
    });
    expect(mailBody('invoice', d)).toEqual({
      to: ['ar@pine.example'],
      subject: 'Invoice 1001',
      message: 'Hi',
      attachInvoice: false,
    });
    expect(mailBody('estimate', { ...d, cc: ['x@y.io'], attachPdf: true })).toMatchObject({
      cc: ['x@y.io'],
      attachEstimate: true,
    });
    expect(mailBody('creditNote', d)).toMatchObject({ attachPdf: false });
    expect(draftFromState('receipt', { to: null }).attachPdf).toBe(true);
  });

  it('asks the engine for a PDF with Accept: application/pdf', async () => {
    let accept: string | null = null;
    stubEngine((req) => {
      accept = req.headers.get('accept');
      return new URL(req.url).pathname === '/api/sale-invoices/9' ? { body: {} } : undefined;
    });
    await sendApi.pdf('invoice', '9');
    expect(accept).toBe('application/pdf');
  });

  it('posts the mail to the engine endpoint and reads the sent log', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/sale-estimates/4/mail' && req.method === 'POST') return { body: {} };
      if (path === '/api/ob/sent-mails')
        return {
          body: { sent_mails: [{ doc_id: 4, sent_to: 'a@b.io', sent_at: '2026-12-14 10:00:00', count: 1 }] },
        };
      if (path === '/api/ob/mail/status') return { body: { configured: false } };
      return undefined;
    });
    await sendApi.send('estimate', '4', {
      to: ['a@b.io'],
      cc: [],
      subject: 'S',
      message: 'M',
      attachPdf: true,
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/sale-estimates/4/mail',
      body: { to: ['a@b.io'], subject: 'S', message: 'M', attachEstimate: true },
    });
    expect(await sendApi.sentMails('estimate', ['4'])).toEqual([
      { docId: '4', sentTo: 'a@b.io', sentAt: '2026-12-14 10:00:00', count: 1 },
    ]);
    expect(calls[1]?.search).toBe('?docType=estimate&docIds=4');
    expect(await sendApi.mailConfigured()).toBe(false);
  });

  it('sends a statement with its parameters (open item drops the date range)', async () => {
    const calls = stubEngine(() => ({ body: { sent: true, to: ['a@b.io'] } }));
    await sendApi.sendStatement(
      '7',
      { statementType: 'open_item', statementDate: '2026-12-31', startDate: '2026-12-01' },
      { to: ['a@b.io'], cc: [], subject: 'S', message: 'M', attachPdf: true },
    );
    expect(calls[0]).toMatchObject({
      path: '/api/ob/customers/7/statement/mail',
      body: {
        statementType: 'open_item',
        statementDate: '2026-12-31',
        to: ['a@b.io'],
        cc: [],
        subject: 'S',
        message: 'M',
        attachPdf: true,
      },
    });
    expect((calls[0]?.body as Record<string, unknown>).startDate).toBeUndefined();
  });
});
