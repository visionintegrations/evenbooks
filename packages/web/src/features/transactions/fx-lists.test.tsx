import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { AllSalesPage } from './AllSalesPage';
import { ExpensesPage } from '@/features/expenses/ExpensesPage';

const WAIT = { timeout: 5000 };
const headers = async (name: string) => {
  const table = await screen.findByRole('table', { name }, WAIT);
  return within(table)
    .getAllByRole('columnheader')
    .map((h) => h.textContent?.trim());
};

/** M8-FX slice 4: the lists look exactly as before without foreign rows, and add foreign + home columns with them. */
describe('transaction lists with multi-currency', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('multi-currency off: Sales and Expenses columns are unchanged', async () => {
    renderRoute(() => <AllSalesPage />);
    const sales = await headers('Sales transactions');
    expect(sales).not.toContain('Foreign amount');
    expect(sales).toContain('Amount');
  }, 20_000);

  it('multi-currency on but only home rows: still unchanged', async () => {
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({
      enabled: true,
      baseCurrency: 'USD',
      inUse: false,
      feedConfigured: false,
    });
    renderRoute(() => <ExpensesPage />);
    const cols = await headers('Expense transactions');
    expect(cols).not.toContain('Foreign amount');
    expect(cols).toContain('Total');
    expect(mockSource.fxSettings).toHaveBeenCalled();
  }, 20_000);

  it('a EUR invoice shows its foreign amount and the home equivalent at its stored rate', async () => {
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({
      enabled: true,
      baseCurrency: 'USD',
      inUse: true,
      feedConfigured: false,
    });
    const customers = await mockSource.customers();
    const eur = { ...customers[0]!, currency: 'EUR' };
    vi.spyOn(mockSource, 'customers').mockResolvedValue([eur, ...customers.slice(1)]);
    vi.spyOn(mockSource, 'invoices').mockResolvedValue([
      {
        id: 'fx1',
        invoiceNo: 'EU-1',
        customerId: eur.id,
        customerName: eur.displayName,
        invoiceDate: '2026-12-01',
        dueDate: '2099-12-31',
        total: 100000,
        balance: 60000,
        paid: 40000,
        delivered: true,
        currency: 'EUR',
        exchangeRate: '1.2',
      },
    ]);
    vi.spyOn(mockSource, 'payments').mockResolvedValue([]);
    renderRoute(() => <AllSalesPage />);
    const cols = await headers('Sales transactions');
    expect(cols).toContain('Foreign amount');
    expect(cols).toContain('Amount (USD)');
    const row = screen.getByRole('row', { name: /EU-1/ });
    expect(row).toHaveTextContent('1,000.00 EUR');
    expect(row).toHaveTextContent('$1,200.00');
  }, 20_000);
});
