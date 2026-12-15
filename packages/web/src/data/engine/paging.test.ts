import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { engineSalesForms } from './sales-forms';

const pageOf = (req: Request) => Number(new URL(req.url).searchParams.get('page') ?? 1);
const pathOf = (req: Request) => new URL(req.url).pathname;

describe('reading every page of an engine list', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  const rawInvoice = (id: number) => ({
    id,
    invoice_no: `INV-${id}`,
    customer_id: 1,
    invoice_date: '2026-11-01',
    due_date: '2026-12-01',
    total: 10,
    due_amount: 10,
    payment_amount: 0,
    is_delivered: true,
  });

  it('invoices({ all: true }) reads past the first 1,000 until the reported total', async () => {
    const calls = stubEngine((req) => {
      if (pathOf(req) !== '/api/sale-invoices') return undefined;
      const page = pageOf(req);
      const data =
        page === 1 ? Array.from({ length: 1000 }, (_, i) => rawInvoice(i + 1)) : [rawInvoice(1001)];
      return { body: { data: page <= 2 ? data : [], pagination: { total: 1001 } } };
    });
    expect(await engineSource.invoices({ all: true })).toHaveLength(1001);
    expect(calls.map((c) => new URLSearchParams(c.search).get('page'))).toEqual(['1', '2']);
    // The list screen still reads one page.
    expect(await engineSource.invoices()).toHaveLength(1000);
  });

  it('creditMemos({ all: true }) reads every page of credit notes', async () => {
    const note = (id: number) => ({
      id,
      credit_note_number: `CM-${id}`,
      customer_id: 1,
      total: 5,
      credits_remaining: 5,
    });
    const calls = stubEngine((req) => {
      switch (pathOf(req)) {
        case '/api/credit-notes': {
          const page = pageOf(req);
          return { body: { credit_notes: page <= 2 ? [note(page)] : [] } };
        }
        case '/api/ob/refund-receipts':
          return { body: { data: [] } };
        case '/api/voids':
          return { body: { data: [] } };
        default:
          return undefined;
      }
    });
    const memos = await engineSalesForms.creditMemos({ all: true });
    expect(memos.map((m) => m.number)).toEqual(['CM-1', 'CM-2']);
    expect(calls.filter((c) => c.path === '/api/credit-notes')).toHaveLength(3);
  });
});
