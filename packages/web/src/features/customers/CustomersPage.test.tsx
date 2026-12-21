import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { CustomersPage } from './CustomersPage';

const WAIT = { timeout: 5000 };

describe('<CustomersPage /> overdue figures', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it("counts overdue invoices past the engine's first 1,000 (every page is read once)", async () => {
    // Page 1: 1,000 current invoices for customer 1. Page 2: one overdue invoice for customer 2.
    const current = Array.from({ length: 1000 }, (_, i) => ({
      id: i + 1,
      invoice_no: `INV-${i + 1}`,
      customer_id: 1,
      invoice_date: '2026-11-01',
      due_date: '2999-12-31',
      total: 10,
      due_amount: 10,
      payment_amount: 0,
      is_delivered: true,
    }));
    const overdue = {
      id: 5000,
      invoice_no: 'INV-5000',
      customer_id: 2,
      invoice_date: '2020-01-01',
      due_date: '2020-02-01',
      total: 345,
      due_amount: 345,
      payment_amount: 0,
      is_delivered: true,
      is_overdue: true,
    };
    const calls = stubEngine((req) => {
      const url = new URL(req.url);
      switch (url.pathname) {
        case '/api/customers':
          return {
            body: {
              data: url.searchParams.get('inactive_mode')
                ? []
                : [
                    { id: 1, display_name: 'Birch Studio', balance: 10000, active: true },
                    { id: 2, display_name: 'Cedar Works', balance: 345, active: true },
                  ],
              pagination: { total: 2 },
            },
          };
        case '/api/sale-invoices': {
          const page = Number(url.searchParams.get('page') ?? 1);
          return {
            body: { data: page === 1 ? current : page === 2 ? [overdue] : [], pagination: { total: 1001 } },
          };
        }
        case '/api/credit-notes':
          // One open credit and one fully used: only the open one is counted.
          return {
            body: {
              credit_notes: [
                { id: 1, credit_note_number: 'CN-1', customer_id: 1, total: 20, credits_remaining: 20 },
                { id: 2, credit_note_number: 'CN-2', customer_id: 1, total: 30, credits_remaining: 0 },
              ],
              pagination: { total: 2 },
            },
          };
        case '/api/ob/refund-receipts':
        case '/api/voids':
          return { body: { data: [] } };
        case '/api/payments-received':
          return { body: { data: [], pagination: { total: 0 } } };
        case '/api/organization/current':
          return { body: { metadata: { base_currency: 'USD' } } };
        case '/api/ob/fx/settings':
          return { body: { enabled: false, base_currency: 'USD', in_use: false } };
        default:
          return undefined;
      }
    });
    renderRoute(() => <CustomersPage />, { routePath: '/customers' });
    const bar = await screen.findByRole('group', { name: 'Money bar' }, WAIT);
    const overdueButton = await within(bar).findByRole('button', { name: /1 OVERDUE INVOICES/ }, WAIT);
    expect(overdueButton).toHaveTextContent('$345');
    // 1,001 invoices and one open credit are counted, not the two customers they belong to.
    expect(
      await within(bar).findByRole('button', { name: /1002 OPEN INVOICES AND CREDITS/ }, WAIT),
    ).toBeInTheDocument();
    // The full list is read once: page 2 only by the all-pages query.
    const page2 = calls.filter(
      (c) => c.path === '/api/sale-invoices' && new URLSearchParams(c.search).get('page') === '2',
    );
    expect(page2).toHaveLength(1);
  });
});
