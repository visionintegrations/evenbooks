import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { CustomerDetailPage } from './CustomerDetailPage';

const WAIT = { timeout: 5000 };
const invoice = (id: number, customerId: number, dueDate: string, amount: number) => ({
  id,
  invoice_no: `INV-${id}`,
  customer_id: customerId,
  invoice_date: '2020-01-01',
  due_date: dueDate,
  total: amount,
  due_amount: amount,
  payment_amount: 0,
  is_delivered: true,
});

function engine(invoicesFail = false) {
  return stubEngine((req) => {
    const url = new URL(req.url);
    switch (url.pathname) {
      case '/api/customers/2':
        return { body: { id: 2, display_name: 'Cedar Works', balance: 345, active: true } };
      case '/api/sale-invoices': {
        if (invoicesFail) return { status: 403, body: { message: 'no' } };
        const page = Number(url.searchParams.get('page') ?? 1);
        // The company's newest 1,000 invoices are another customer's; this customer's overdue one is on page 2.
        const newest = Array.from({ length: 1000 }, (_, i) => invoice(i + 1, 1, '2999-12-31', 10));
        return {
          body: {
            data: page === 1 ? newest : page === 2 ? [invoice(5000, 2, '2020-02-01', 345)] : [],
            pagination: { total: 1001 },
          },
        };
      }
      case '/api/ob/fx/settings':
        return { body: { enabled: false, base_currency: 'USD', in_use: false } };
      default:
        return undefined;
    }
  });
}

const overdue = () => screen.getByText('Overdue', { selector: 'dt' }).nextElementSibling;

describe('<CustomerDetailPage /> overdue', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it("counts an overdue invoice older than the company's newest 1,000", async () => {
    engine();
    renderRoute(CustomerDetailPage, { routePath: '/customers/$id', url: '/customers/2' });
    await screen.findByRole('heading', { name: /Cedar Works/ }, WAIT);
    await waitFor(() => expect(overdue()).toHaveTextContent('$345.00'), WAIT);
  });

  it('shows a dash, not $0.00, when the invoices cannot be read', async () => {
    const calls = engine(true);
    renderRoute(CustomerDetailPage, { routePath: '/customers/$id', url: '/customers/2' });
    await screen.findByRole('heading', { name: /Cedar Works/ }, WAIT);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sale-invoices')).toBe(true), WAIT);
    expect(overdue()).toHaveTextContent('–');
  });
});
