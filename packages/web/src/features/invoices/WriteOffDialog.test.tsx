import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Dialog } from '@/components/ui/dialog';
import { ToastProvider } from '@/components/ui/toast';
import type { Account, InvoiceDetail } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import {
  canWriteOff,
  defaultWriteOffAccount,
  writeOffAccounts,
  writeOffDateProblem,
  WriteOffDialog,
} from './WriteOffDialog';

const source = {
  accounts: vi.fn(),
  closingDate: vi.fn(),
  writeOffInvoice: vi.fn(),
};
vi.mock('@/data/source', () => ({ ds: () => source }));

const acct = (id: string, name: string, accountType = 'expense', active = true): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active,
  balance: null,
  balanceSheet: false,
  system: false,
});

const invoice = (over: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  id: '9',
  invoiceNo: '1009',
  customerId: '5',
  customerName: 'Harbor Cafe',
  invoiceDate: '2026-11-01',
  dueDate: '2026-12-01',
  total: 12_000,
  balance: 12_000,
  paid: 0,
  delivered: true,
  termId: null,
  poNumber: '',
  message: '',
  discount: null,
  lines: [],
  subtotal: 12_000,
  writtenOff: null,
  ...over,
});

describe('write-off helpers', () => {
  const accounts = [
    acct('1', 'Rent'),
    acct('2', 'Bad debt'),
    acct('3', 'Accounts Receivable', 'accounts-receivable'),
    acct('4', 'Old bad debt', 'expense', false),
    acct('5', 'Materials', 'cost-of-goods-sold'),
  ];

  it('offers only active expense accounts and preselects "Bad debt"', () => {
    expect(writeOffAccounts(accounts).map((a) => a.id)).toEqual(['2', '5', '1']);
    expect(defaultWriteOffAccount(accounts)).toBe('2');
    expect(defaultWriteOffAccount([acct('7', 'BAD DEBTS ')])).toBe('7');
    expect(defaultWriteOffAccount([acct('1', 'Rent')])).toBe('');
    expect(defaultWriteOffAccount([acct('8', 'Bad debt', 'expense', false)])).toBe('');
  });

  it('refuses dates before the invoice or on or before the closing date', () => {
    expect(writeOffDateProblem('2026-12-10', '2026-11-01', null)).toBeNull();
    expect(writeOffDateProblem('2026-10-31', '2026-11-01', null)).toMatch(/before the invoice date/);
    expect(writeOffDateProblem('2026-11-30', '2026-11-01', '2026-11-30')).toMatch(
      /closed through 2026-11-30/,
    );
    expect(writeOffDateProblem('2026-12-01', '2026-11-01', '2026-11-30')).toBeNull();
    expect(writeOffDateProblem('', '2026-11-01', null)).toMatch(/Enter the write-off date/);
  });

  it('allows a write-off only on a posted invoice with an open balance and no write-off', () => {
    expect(canWriteOff(invoice())).toBe(true);
    expect(canWriteOff(invoice({ balance: 4_000, paid: 8_000 }))).toBe(true);
    expect(canWriteOff(invoice({ balance: 0, paid: 12_000 }))).toBe(false);
    expect(canWriteOff(invoice({ delivered: false }))).toBe(false);
    expect(
      canWriteOff(invoice({ writtenOff: { amount: 12_000, date: '2026-12-01', expenseAccountId: '2' } })),
    ).toBe(false);
    expect(canWriteOff(undefined)).toBe(false);
  });
});

describe('WriteOffDialog', () => {
  let onDone: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    onDone = vi.fn();
    source.accounts.mockResolvedValue([acct('1', 'Rent'), acct('2', 'Bad debt')]);
    source.closingDate.mockResolvedValue({ closingDate: '2026-11-15', mode: 'warn', hasPassword: false });
    source.writeOffInvoice.mockResolvedValue(undefined);
  });

  const renderDialog = (inv = invoice()) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Dialog open>
            <WriteOffDialog invoice={inv} onDone={onDone} />
          </Dialog>
        </ToastProvider>
      </QueryClientProvider>,
    );
  };

  it('shows the open balance, preselects Bad debt and saves with today by default', async () => {
    renderDialog(invoice({ balance: 7_000, paid: 5_000 }));
    expect(screen.getByTestId('writeoff-amount').textContent).toBe('$70.00');
    const account = screen.getByLabelText('Expense account') as HTMLSelectElement;
    await waitFor(() => expect(account.value).toBe('2'));
    const date = screen.getByLabelText('Write-off date') as HTMLInputElement;
    expect(date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: 'Customer closed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Write off' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(source.writeOffInvoice).toHaveBeenCalledWith('9', {
      date: date.value,
      expenseAccountId: '2',
      reason: 'Customer closed',
    });
  });

  it('makes the user pick an account when there is no Bad debt account', async () => {
    source.accounts.mockResolvedValue([acct('1', 'Rent')]);
    renderDialog();
    await waitFor(() => expect(screen.getByRole('option', { name: 'Rent' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Write off' }));
    expect(await screen.findByText(/Choose the expense account/)).toBeTruthy();
    expect(source.writeOffInvoice).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Expense account'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Write off' }));
    await waitFor(() => expect(source.writeOffInvoice).toHaveBeenCalled());
    expect(source.writeOffInvoice.mock.calls[0]![1]).toMatchObject({ expenseAccountId: '1' });
  });

  it('blocks a date in the closed period without calling the engine', async () => {
    renderDialog();
    await waitFor(() =>
      expect((screen.getByLabelText('Expense account') as HTMLSelectElement).value).toBe('2'),
    );
    await waitFor(() => expect(source.closingDate).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Write-off date'), { target: { value: '2026-11-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Write off' }));
    expect(await screen.findByText(/closed through 2026-11-15/)).toBeTruthy();
    expect(source.writeOffInvoice).not.toHaveBeenCalled();
  });

  it('shows the engine refusal and stays open', async () => {
    source.writeOffInvoice.mockRejectedValue(
      new ApiError('The invoice has no open balance to write off.', 400, ['WRITEOFF_NO_OPEN_BALANCE']),
    );
    renderDialog();
    await waitFor(() =>
      expect((screen.getByLabelText('Expense account') as HTMLSelectElement).value).toBe('2'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Write off' }));
    expect(await screen.findByText(/no open balance/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });
});
