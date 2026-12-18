import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoiceBody } from '@/data/engine/invoices';
import { billBody } from '@/data/engine/purchases';
import type { BillInput, Dimensions, InvoiceInput } from '@/data/types';
import { BillFormPage } from '@/features/bills/BillFormPage';
import { InvoiceFormPage } from '@/features/invoices/InvoiceFormPage';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';

// Invoice validation is covered by the schema tests; here every submit is valid.
vi.mock('@hookform/resolvers/zod', () => ({
  zodResolver: () => async (values: unknown) => ({ values, errors: {} }),
}));

const DIMS: Dimensions = {
  classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
  locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
};
const WAIT = { timeout: 5000 };
const RATE_KEY = /exchange_?rate/i;

/**
 * M8-FX slice 3: with multi-currency ON, a document for a home-currency contact (sample customers and vendors are
 * USD, the sample home currency) sends exactly what it sent before: no exchange rate key at all.
 */
describe('home-currency documents with multi-currency on', () => {
  beforeEach(() => {
    resetMockState();
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    // A stored rate for another currency must not leak onto a home document.
    vi.spyOn(mockSource, 'exchangeRates').mockResolvedValue([
      { id: 'r1', currencyCode: 'EUR', date: '2026-01-01', rate: '1.1', source: 'manual' },
    ]);
  });
  afterEach(() => vi.restoreAllMocks());

  it('an invoice for a home customer has no exchangeRate in its input or request body', async () => {
    const save = vi.spyOn(mockSource, 'saveInvoice');
    const user = userEvent.setup();
    renderRoute(() => <InvoiceFormPage />, {
      routePath: '/invoices/new',
      url: '/invoices/new?customerId=c01',
    });
    await screen.findByDisplayValue('Avery Chen', {}, WAIT);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled(), WAIT);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), WAIT);
    const input = save.mock.calls[0]![1] as InvoiceInput;
    expect(input.customerId).toBe('c01');
    expect(mockSource.fxSettings).toHaveBeenCalled(); // multi-currency really was on for this form
    expect(input).not.toHaveProperty('exchangeRate');
    expect(screen.queryByRole('region', { name: /^Currency$/ })).toBeNull();
    expect(JSON.stringify(invoiceBody(input))).not.toMatch(RATE_KEY);
  }, 20_000);

  it('a bill for a home vendor has no exchangeRate in its input or request body', async () => {
    const save = vi.spyOn(mockSource, 'saveBill');
    const user = userEvent.setup();
    renderRoute(() => <BillFormPage />, { routePath: '/bills/new', url: '/bills/new?vendorId=v01' });
    const category = await screen.findByRole('combobox', { name: 'Category, line 1' }, WAIT);
    await user.type(screen.getByLabelText('Bill no.'), 'HB-1');
    await user.click(category);
    await user.type(category, 'Office');
    await user.click(await screen.findByRole('option', { name: /Office supplies/ }, WAIT));
    await user.type(screen.getByLabelText('Amount, line 1'), '50');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), WAIT);
    const input = save.mock.calls[0]![1] as BillInput;
    expect(input).toMatchObject({ vendorId: 'v01', categoryLines: [{ accountId: 'exp2', amount: 5_000 }] });
    expect(mockSource.fxSettings).toHaveBeenCalled(); // multi-currency really was on for this form
    expect(input).not.toHaveProperty('exchangeRate');
    expect(screen.queryByRole('region', { name: /^Currency$/ })).toBeNull();
    expect(JSON.stringify(billBody(input, DIMS))).not.toMatch(RATE_KEY);
  }, 20_000);
});
