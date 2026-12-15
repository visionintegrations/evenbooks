import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { mockSource, resetMockState } from '@/mocks/api';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import type { ExpenseSummary } from '@/data/types';
import { CustomerDetailPage } from '@/features/customers/CustomerDetailPage';
import { VendorDetailPage } from '@/features/vendors/VendorDetailPage';
import { ExpensesPage } from '@/features/expenses/ExpensesPage';
import { RegisterPage } from '@/features/register/RegisterPage';

const WAIT = { timeout: 5000 };
const ON = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
const headers = async (name: string) => {
  const table = await screen.findByRole('table', { name }, WAIT);
  return within(table)
    .getAllByRole('columnheader')
    .map((h) => h.textContent?.trim());
};
const expense = (payeeId: string, payeeName: string): ExpenseSummary => ({
  id: 'fx-exp',
  paymentDate: '2026-12-01',
  refNo: 'EXP-77',
  payeeId,
  payeeName,
  paymentAccountId: 'bank',
  paymentAccountName: 'Checking',
  category: 'Supplies',
  total: 10000,
});

/** M8-FX slice 4: contact pages and registers with multi-currency off look as before; expenses stay home. */
describe('contact pages and registers with multi-currency', () => {
  beforeEach(() => resetMockState());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('multi-currency off: a EUR customer’s page has no home column and no foreign formatting', async () => {
    const [c] = await mockSource.customers();
    const detail = await mockSource.customer(c!.id);
    vi.spyOn(mockSource, 'customer').mockResolvedValue({ ...detail, currency: 'EUR' });
    renderRoute(() => <CustomerDetailPage />, { routePath: '/customers/$id', url: `/customers/${c!.id}` });
    const cols = await headers('Transactions');
    expect(cols.some((h) => h?.startsWith('Total ('))).toBe(false);
    expect(cols).not.toContain('Foreign amount');
    expect(screen.queryByText(/ EUR$/)).toBeNull();
  }, 20_000);

  it('multi-currency off: a EUR vendor’s page has no home column', async () => {
    const [v] = await mockSource.vendors();
    const detail = await mockSource.vendor(v!.id);
    vi.spyOn(mockSource, 'vendor').mockResolvedValue({ ...detail, currency: 'EUR' });
    renderRoute(() => <VendorDetailPage />, { routePath: '/vendors/$id', url: `/vendors/${v!.id}` });
    const cols = await headers('Transactions');
    expect(cols.some((h) => h?.startsWith('Total ('))).toBe(false);
    expect(screen.queryByText(/ EUR$/)).toBeNull();
  }, 20_000);

  it('an expense paid to a EUR vendor stays in home currency on the Expenses list and the vendor page', async () => {
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue(ON);
    const [v] = await mockSource.vendors();
    const vendors = await mockSource.allVendors();
    vi.spyOn(mockSource, 'allVendors').mockResolvedValue(
      vendors.map((x) => (x.id === v!.id ? { ...x, currency: 'EUR' } : x)),
    );
    vi.spyOn(mockSource, 'vendors').mockResolvedValue(
      (await mockSource.vendors()).map((x) => (x.id === v!.id ? { ...x, currency: 'EUR' } : x)),
    );
    vi.spyOn(mockSource, 'expenses').mockResolvedValue([expense(v!.id, v!.displayName)]);
    vi.spyOn(mockSource, 'bills').mockResolvedValue([]);
    vi.spyOn(mockSource, 'billPayments').mockResolvedValue([]);
    const list = renderRoute(() => <ExpensesPage />);
    const cols = await headers('Expense transactions');
    expect(cols).not.toContain('Foreign amount');
    const row = screen.getByRole('row', { name: /EXP-77/ });
    expect(row).toHaveTextContent('$100.00');
    expect(row).not.toHaveTextContent('EUR');
    list.unmount();

    const detail = await mockSource.vendor(v!.id);
    vi.spyOn(mockSource, 'vendor').mockResolvedValue({ ...detail, currency: 'EUR' });
    renderRoute(() => <VendorDetailPage />, { routePath: '/vendors/$id', url: `/vendors/${v!.id}` });
    await headers('Transactions');
    const vrow = screen.getByRole('row', { name: /Expense/ });
    expect(vrow).toHaveTextContent('$100.00');
    expect(vrow).not.toHaveTextContent('EUR');
  }, 20_000);

  it('multi-currency off: a EUR bank register shows no currency note and the usual columns', async () => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    let enabled = false;
    stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/ob/fx/settings') return { body: { enabled, base_currency: 'USD', in_use: enabled } };
      if (path === '/api/accounts')
        return {
          body: {
            accounts: [
              {
                id: 9,
                name: 'Euro Bank',
                code: '1009',
                account_type: 'bank',
                account_type_label: 'Bank',
                account_normal: 'debit',
                currency_code: 'EUR',
                amount: 0,
                active: true,
              },
            ],
          },
        };
      if (path === '/api/ob/reports/transactions')
        return { body: { title: 'Transactions', columns: [], rows: [] } };
      return undefined;
    });
    const off = renderRoute(() => <RegisterPage />, {
      routePath: '/register/$accountId',
      url: '/register/9',
    });
    expect(await screen.findByText(/Euro Bank/, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByTestId('register-currency-note')).toBeNull();
    off.unmount();
    enabled = true;
    renderRoute(() => <RegisterPage />, { routePath: '/register/$accountId', url: '/register/9' });
    expect(await screen.findByTestId('register-currency-note', {}, WAIT)).toHaveTextContent('A EUR account.');
  }, 20_000);
});
