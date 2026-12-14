import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type * as SalesForms from '@/data/sales-forms';
import { renderRoute } from '@/test/render-route';
import { mockSalesForms } from '@/mocks/sales-forms';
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
});
