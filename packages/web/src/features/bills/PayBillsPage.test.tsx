import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Account, BillSummary, PayBillsInput, Preferences, Vendor } from '@/data/types';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { PayBillsPage } from './PayBillsPage';

const WAIT = { timeout: 5000 };

const checking: Account = {
  id: 'chk',
  name: 'Checking',
  code: '',
  accountType: 'bank',
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: 1_000_000,
  balanceSheet: true,
  system: false,
  currency: null,
};
const bill = (over: Partial<BillSummary>): BillSummary => ({
  id: 'b',
  billNo: '',
  vendorId: 'v',
  vendorName: '',
  billDate: '2026-11-01',
  dueDate: '2099-11-30',
  total: 0,
  balance: 0,
  paid: 0,
  open: true,
  ...over,
});
// A EUR bill without its own currency field from a vendor that is now inactive (not in the active vendor list),
// and a home bill that carries its currency.
const eurBill = bill({
  id: 'b1',
  billNo: 'MV-1',
  vendorId: 'v-old',
  vendorName: 'Atelier',
  total: 50_000,
  balance: 50_000,
});
const usdBill = bill({
  id: 'b2',
  billNo: 'HB-1',
  vendorId: 'v-home',
  vendorName: 'Harbor',
  total: 20_000,
  balance: 20_000,
  currency: 'USD',
});
const vendor = (id: string, currency: string, active: boolean): Vendor => ({
  id,
  displayName: id,
  mailingAddress: '',
  openBalance: 0,
  active,
  currency,
});

describe('<PayBillsPage /> multi-currency (M8-FX slice 3)', () => {
  let payBills: MockInstance<typeof mockSource.payBills>;
  beforeEach(() => {
    resetMockState();
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    vi.spyOn(mockSource, 'exchangeRates').mockResolvedValue([
      { id: 'r1', currencyCode: 'EUR', date: '2026-01-01', rate: '1.1', source: 'manual' },
    ]);
    vi.spyOn(mockSource, 'accounts').mockResolvedValue([checking]);
    vi.spyOn(mockSource, 'preferences').mockResolvedValue({} as Preferences);
    vi.spyOn(mockSource, 'openBills').mockResolvedValue([eurBill, usdBill]);
    // The active list doesn't have the inactive vendor: the page must not rely on it.
    vi.spyOn(mockSource, 'vendors').mockResolvedValue([vendor('v-home', 'USD', true)]);
    payBills = vi.spyOn(mockSource, 'payBills').mockResolvedValue({
      paid: [
        { vendorId: 'v-old', paymentId: 'p1', amount: 50_000 },
        { vendorId: 'v-home', paymentId: 'p2', amount: 20_000 },
      ],
      failed: null,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  // fx-3b: each bill's currency comes from the engine's open-bills list (no vendor lookup any more).
  const fxBill = (id: string, number: string, currency: string, due: number, dueHome: number) => ({
    id,
    number,
    date: '2026-11-01',
    dueDate: '2026-12-01',
    total: due,
    due,
    currency,
    exchangeRate: currency === 'USD' ? '1' : '1.1',
    dueHome,
  });

  it('takes each bill’s currency from the open-bills list, asks its rate and keeps totals per currency', async () => {
    const vendorsCalled = vi.spyOn(mockSource, 'allVendors');
    vi.spyOn(mockSource, 'fxOpenDocuments').mockResolvedValue([
      fxBill('b1', 'MV-1', 'EUR', 50_000, 55_000),
      fxBill('b2', 'HB-1', 'USD', 20_000, 20_000),
    ]);
    const user = userEvent.setup();
    renderRoute(() => <PayBillsPage />, { routePath: '/pay-bills' });
    await user.click(await screen.findByLabelText('Pay bill MV-1', {}, WAIT));
    await user.click(screen.getByLabelText('Pay bill HB-1'));
    const rates = await screen.findByRole('region', { name: 'Exchange rates' }, WAIT);
    expect(within(rates).getByLabelText('Exchange rate for EUR bills')).toHaveValue('1.1');
    // The foreign bill's open balance in home currency, from the engine's due_amount_home.
    expect(screen.getAllByTestId('balance-home').map((c) => c.textContent)).toContain('$550.00');
    // Never €500 + $200 = "$700.00": one total per currency, each in its own currency.
    const total = screen.getByTestId('pay-bills-total');
    expect(total).toHaveTextContent('€500.00');
    expect(total).toHaveTextContent('$200.00');
    expect(total).not.toHaveTextContent('700.00');

    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(payBills).toHaveBeenCalledTimes(1), WAIT);
    const input = payBills.mock.calls[0]![0] as PayBillsInput;
    expect(input.payments).toEqual([
      { billId: 'b1', vendorId: 'v-old', amount: 50_000, exchangeRate: '1.1' },
      { billId: 'b2', vendorId: 'v-home', amount: 20_000 },
    ]);
    expect(
      await screen.findByText(/^2 bill payments of €500\.00 and \$200\.00 saved\./, {}, WAIT),
    ).toBeInTheDocument();
    expect(vendorsCalled).not.toHaveBeenCalled();
  }, 20_000);

  it('blocks Save while a picked bill’s currency is unknown (open bills not loaded), never posting at rate 1', async () => {
    vi.spyOn(mockSource, 'fxOpenDocuments').mockRejectedValue(new Error('Server down'));
    const user = userEvent.setup();
    renderRoute(() => <PayBillsPage />, { routePath: '/pay-bills' });
    await user.click(await screen.findByLabelText('Pay bill MV-1', {}, WAIT));
    expect(
      await screen.findByText(/can’t tell which currency bill MV-1 is in/, {}, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Exchange rates' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/can’t tell which currency bill MV-1 is in/);
    expect(payBills).not.toHaveBeenCalled();

    // The home bill carries its own currency, so it can still be paid on its own.
    await user.click(screen.getByLabelText('Pay bill MV-1'));
    await user.click(screen.getByLabelText('Pay bill HB-1'));
    expect(screen.getByTestId('pay-bills-total')).toHaveTextContent('$200.00');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(payBills).toHaveBeenCalledTimes(1), WAIT);
    expect((payBills.mock.calls[0]![0] as PayBillsInput).payments).toEqual([
      { billId: 'b2', vendorId: 'v-home', amount: 20_000 },
    ]);
  }, 20_000);

  it('blocks Save while the multi-currency setting is still loading', async () => {
    vi.spyOn(mockSource, 'fxSettings').mockReturnValue(new Promise(() => {}));
    vi.spyOn(mockSource, 'allVendors').mockResolvedValue([
      vendor('v-home', 'USD', true),
      vendor('v-old', 'EUR', false),
    ]);
    const user = userEvent.setup();
    renderRoute(() => <PayBillsPage />, { routePath: '/pay-bills' });
    await user.click(await screen.findByLabelText('Pay bill MV-1', {}, WAIT));
    expect(
      await screen.findByText(/can’t tell which currency bill MV-1 is in yet.*Wait a moment/, {}, WAIT),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/can’t tell which currency bill MV-1 is in/);
    expect(payBills).not.toHaveBeenCalled();
  }, 20_000);

  it('blocks Save when the multi-currency setting fails to load, never treating it as off', async () => {
    vi.spyOn(mockSource, 'fxSettings').mockRejectedValue(new Error('Server down'));
    vi.spyOn(mockSource, 'allVendors').mockResolvedValue([
      vendor('v-home', 'USD', true),
      vendor('v-old', 'EUR', false),
    ]);
    const user = userEvent.setup();
    renderRoute(() => <PayBillsPage />, { routePath: '/pay-bills' });
    await user.click(await screen.findByLabelText('Pay bill MV-1', {}, WAIT));
    expect(
      await screen.findByText(
        /^The currency settings couldn’t be loaded.*bill MV-1.*Reload the page/,
        {},
        WAIT,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/currency settings couldn’t be loaded/);
    expect(payBills).not.toHaveBeenCalled();
  }, 20_000);
});

describe('<PayBillsPage /> payment account list', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never offers Undeposited Funds (by slug) but keeps bank and petty cash accounts', async () => {
    resetMockState();
    vi.spyOn(mockSource, 'preferences').mockResolvedValue({} as Preferences);
    vi.spyOn(mockSource, 'openBills').mockResolvedValue([]);
    vi.spyOn(mockSource, 'accounts').mockResolvedValue([
      checking,
      { ...checking, id: 'pc', name: 'Petty Cash', accountType: 'cash' },
      // A renamed system account: only the slug identifies it.
      {
        ...checking,
        id: 'uf',
        name: 'Customer clearing',
        accountType: 'cash',
        system: true,
        slug: 'undeposited-funds',
      },
    ]);
    renderRoute(() => <PayBillsPage />, { routePath: '/pay-bills' });
    const select = await screen.findByLabelText('Payment account', {}, WAIT);
    const names = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toEqual(expect.arrayContaining(['Checking', 'Petty Cash']));
    expect(names).not.toContain('Customer clearing');
  });
});
