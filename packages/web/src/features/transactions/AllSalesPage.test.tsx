import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type * as SalesForms from '@/data/sales-forms';
import { renderRoute } from '@/test/render-route';
import { mockSalesForms } from '@/mocks/sales-forms';
import { mockSource } from '@/mocks/api';
import { InvoicesPage } from '@/features/invoices/InvoicesPage';
import { AllSalesPage } from './AllSalesPage';

// Sample data, except the P4c sales receipt list, which fails (e.g. the void lookup is down).
vi.mock('@/data/sales-forms', async (importOriginal) => {
  const actual = await importOriginal<typeof SalesForms>();
  return {
    ...actual,
    sfs: () => ({
      ...mockSalesForms,
      salesReceipts: () => Promise.reject(new Error('Voids are unavailable.')),
    }),
  };
});

describe('AllSalesPage', () => {
  it('says when sales receipts, refund receipts or credit memos fail to load, and still lists the rest', async () => {
    renderRoute(() => <AllSalesPage />);
    expect(await screen.findByText(/couldn’t load, so they’re missing below/)).toBeInTheDocument();
    expect(screen.getByText('Voids are unavailable.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Sales transactions' })).toBeInTheDocument();
  });

  // The engine counts every credit note, refund credits included, so a cap the list hides is still seen.
  it.each([
    ['All sales', () => <AllSalesPage />, 'Sales transactions'],
    ['Invoices', () => <InvoicesPage />, 'Invoices'],
  ])('shows one notice for capped lists on %s', async (_, page, table) => {
    const totals = { invoices: 1500, payments: 0, salesReceipts: 0, creditMemos: 1001 };
    const spy = vi.spyOn(mockSource, 'listTotals').mockResolvedValue(totals);
    const invoices = await mockSource.invoices();
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...invoices[0]!, id: `many-${i}` }));
    const list = vi.spyOn(mockSource, 'invoices').mockResolvedValue(many);
    renderRoute(page);
    await screen.findByRole('table', { name: table });
    expect(await screen.findByText(/Showing the first 1,000/)).toHaveTextContent('invoices (of 1,500)');
    expect(screen.queryByRole('status', { name: 'Partial list' })).toBeNull();
    expect(screen.getAllByText(/the first 1,000/)).toHaveLength(1);
    spy.mockRestore();
    list.mockRestore();
  });
});
