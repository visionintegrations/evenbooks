import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ds } from '@/data/source';
import type { Account } from '@/data/types';
import { renderRoute } from '@/test/render-route';
import { ExpenseEditPage } from './ExpenseFormPage';

const acc = (id: string, name: string, accountType: string, extra: Partial<Account> = {}): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: null,
  balanceSheet: false,
  system: false,
  ...extra,
});

const line = (accountId: string, amount: number) => ({
  accountId,
  description: '',
  amount,
  classId: null,
});

describe('<ExpenseEditPage />', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the account of loan and inactive-account lines, with a negative line, and saves them', async () => {
    vi.spyOn(ds(), 'accounts').mockResolvedValue([
      acc('chk', 'Checking', 'bank'),
      acc('loan', 'Truck loan', 'long-term-liability'),
      acc('old', 'Old rent', 'expense', { active: false }),
      acc('sup', 'Supplies', 'expense'),
    ]);
    vi.spyOn(ds(), 'expense').mockResolvedValue({
      id: '1',
      paymentDate: '2026-12-14',
      refNo: '',
      payeeId: '',
      payeeName: '',
      paymentAccountId: 'chk',
      paymentAccountName: 'Checking',
      category: '-Split-',
      total: 51_500,
      memo: '',
      locationId: null,
      lines: [line('loan', 50_000), line('old', 2_000), line('sup', -500)],
    });
    const save = vi.spyOn(ds(), 'saveExpense');
    const user = userEvent.setup();
    renderRoute(() => <ExpenseEditPage />, { routePath: '/expenses/$id', url: '/expenses/1' });

    expect(await screen.findByRole('combobox', { name: 'Category, line 1' })).toHaveValue('Truck loan');
    expect(screen.getByRole('combobox', { name: 'Category, line 2' })).toHaveValue('Old rent');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![1].lines).toMatchObject([
      { accountId: 'loan', amount: 50_000 },
      { accountId: 'old', amount: 2_000 },
      { accountId: 'sup', amount: -500 },
    ]);
  });
});
