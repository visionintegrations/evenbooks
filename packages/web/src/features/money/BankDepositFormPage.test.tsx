import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Account } from '@/data/types';
import type { BankDeposit } from '@/data/money/types';
import { mockSource, resetMockState } from '@/mocks/api';
import { mockMoney } from '@/mocks/money';
import { renderRoute } from '@/test/render-route';
import { BankDepositFormPage } from './BankDepositFormPage';

const WAIT = { timeout: 5000 };
const account = (over: Partial<Account>): Account => ({
  id: 'a',
  name: 'A',
  code: '',
  accountType: 'bank',
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: 0,
  balanceSheet: true,
  system: false,
  currency: null,
  ...over,
});
const accounts: Account[] = [
  account({ id: 'chk', name: 'Harbor Checking' }),
  account({ id: 'eur', name: 'Euro Bank', currency: 'EUR' }),
  account({
    id: 'inc',
    name: 'Other Income',
    accountType: 'other-income',
    balanceSheet: false,
    balance: null,
  }),
];
const saved = (total: number): BankDeposit => ({
  id: '77',
  depositAccountId: 'eur',
  depositDate: '2026-12-10',
  referenceNo: '',
  memo: '',
  cashBackAccountId: null,
  cashBackAmount: 0,
  cashBackMemo: '',
  total,
  status: 'posted',
  lines: [],
});

describe('<BankDepositFormPage /> amounts by account currency (fx-3b)', () => {
  beforeEach(() => {
    resetMockState();
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    vi.spyOn(mockSource, 'resolveExchangeRate').mockResolvedValue('1.1');
    vi.spyOn(mockSource, 'accounts').mockResolvedValue(accounts);
  });
  afterEach(() => vi.restoreAllMocks());

  const user = () => userEvent.setup();
  const render = () => renderRoute(() => <BankDepositFormPage />, { routePath: '/bank-deposits/new' });
  const pickAccount = async (u: ReturnType<typeof user>, name: RegExp) => {
    await u.click(await screen.findByRole('combobox', { name: 'Account' }, WAIT));
    await u.click(await screen.findByRole('option', { name }));
  };
  const addLine = async (u: ReturnType<typeof user>, amount: string) => {
    await u.click(screen.getByRole('combobox', { name: 'Account, line 1' }));
    await u.click(await screen.findByRole('option', { name: /^Other Income/ }));
    await u.type(screen.getByLabelText('Amount, line 1'), amount);
    await u.tab();
  };
  /** The big header amount's label. */
  const headerLabel = () =>
    screen.getByTestId('bd-amount').parentElement!.previousElementSibling!.textContent;
  const tickFirstPayment = async (u: ReturnType<typeof user>) =>
    u.click(screen.getByRole('checkbox', { name: /^Deposit .* of 425\.00$/ }));

  it('foreign account, lines only: the amount and the saved total in the account currency', async () => {
    const save = vi.spyOn(mockMoney, 'saveBankDeposit').mockResolvedValue(saved(10_000));
    const u = user();
    render();
    await pickAccount(u, /^Euro Bank/);
    await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.1'));
    await addLine(u, '100');
    expect(screen.getByTestId('bd-amount')).toHaveTextContent('€100.00');
    expect(headerLabel()).toBe('Amount');
    // One home figure only: the deposit in home currency.
    expect(screen.getByTestId('bd-home-total')).toHaveTextContent('$110.00');
    expect(screen.queryByTestId('home-total')).toBeNull();
    expect(screen.getByTestId('bd-total')).toHaveTextContent('€100.00');
    await u.click(screen.getByRole('button', { name: 'Save and new' }));
    expect(await screen.findByText(/^Deposit of €100\.00 saved\./, {}, WAIT)).toBeTruthy();
    expect(save.mock.calls[0]![0]).toMatchObject({ depositAccountId: 'eur', exchangeRate: '1.1' });
  });

  it('foreign account with payments ticked: only the home figure, labelled as such', async () => {
    vi.spyOn(mockMoney, 'saveBankDeposit').mockResolvedValue(saved(48_636));
    const u = user();
    render();
    await pickAccount(u, /^Euro Bank/);
    await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.1'));
    await tickFirstPayment(u);
    await addLine(u, '100');
    // $425.00 payment (home value) + €100.00 × 1.1.
    expect(screen.getByTestId('bd-amount')).toHaveTextContent('$535.00');
    expect(headerLabel()).toBe('Deposit in USD');
    expect(screen.getByTestId('bd-amount')).not.toHaveTextContent('€');
    expect(screen.getByTestId('bd-home-total')).toHaveTextContent('$535.00');
    expect(screen.queryByTestId('home-total')).toBeNull();
    expect(screen.getByTestId('bd-total')).toHaveTextContent('$535.00');
    await u.click(screen.getByRole('button', { name: 'Save and new' }));
    // The engine's saved total is in the account's currency.
    expect(await screen.findByText(/^Deposit of €486\.36 saved\./, {}, WAIT)).toBeTruthy();
  });

  it('home account: unchanged, home amounts and no currency box', async () => {
    const u = user();
    render();
    await pickAccount(u, /^Harbor Checking/);
    await tickFirstPayment(u);
    expect(screen.getByTestId('bd-amount')).toHaveTextContent('$425.00');
    expect(screen.getByTestId('bd-total')).toHaveTextContent('$425.00');
    expect(headerLabel()).toBe('Amount');
    expect(screen.queryByTestId('foreign-currency')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Save and new' }));
    expect(await screen.findByText(/^Deposit of \$425\.00 saved\./, {}, WAIT)).toBeTruthy();
  });
});
