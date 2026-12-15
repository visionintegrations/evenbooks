import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { mapInvoiceDetail, type RawInvoice } from './invoices';

const path = (req: Request) => new URL(req.url).pathname;

describe('engine bad-debt write-off (M8 P9b)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('posts the write-off with the account, the date and a trimmed reason, and cancels it', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (
        req.method === 'POST' &&
        (p === '/api/sale-invoices/7/writeoff' || p === '/api/sale-invoices/7/cancel-writeoff')
      )
        return { body: { id: 7 } };
      return undefined;
    });
    await engineSource.writeOffInvoice('7', {
      date: '2026-12-10',
      expenseAccountId: '42',
      reason: '  Gone  ',
    });
    await engineSource.writeOffInvoice('7', { date: '2026-12-10', expenseAccountId: '42', reason: ' ' });
    await engineSource.cancelInvoiceWriteOff('7');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/sale-invoices/7/writeoff',
      'POST /api/sale-invoices/7/writeoff',
      'POST /api/sale-invoices/7/cancel-writeoff',
    ]);
    expect(calls[0]!.body).toEqual({ expenseAccountId: 42, date: '2026-12-10', reason: 'Gone' });
    expect(calls[1]!.body).toEqual({ expenseAccountId: 42, date: '2026-12-10' });
  });

  it('maps the written-off amount and date onto the invoice', () => {
    const raw: RawInvoice = {
      id: 7,
      customerId: 5,
      invoiceDate: '2026-11-01',
      dueDate: '2026-12-01',
      total: 150,
      dueAmount: 0,
      writtenoffAmount: 120,
      writtenoffAt: '2026-12-10T00:00:00.000Z',
      writtenoffExpenseAccountId: 42,
    };
    expect(mapInvoiceDetail(raw).writtenOff).toEqual({
      amount: 12_000,
      date: '2026-12-10',
      expenseAccountId: '42',
    });
    expect(mapInvoiceDetail({ ...raw, writtenoffAt: null }).writtenOff).toBeNull();
  });
});
