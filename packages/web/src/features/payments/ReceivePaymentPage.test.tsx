import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PaymentDetail } from '@/data/types';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ReceivePaymentEditPage } from './ReceivePaymentPage';

// A saved $60.00 payment split by hand: $10.00 on the older invoice 2001, $50.00 on the newer 2002.
const detail = (over: Partial<PaymentDetail> = {}): PaymentDetail => ({
  id: 'p1',
  paymentNo: 'PR-1',
  customerId: 'c1',
  customerName: 'Cove Kite Shop',
  paymentDate: '2026-12-05',
  amount: 6_000,
  referenceNo: '',
  depositAccountId: '',
  memo: '',
  entries: [
    { invoiceId: 'i1', amount: 1_000 },
    { invoiceId: 'i2', amount: 5_000 },
  ],
  invoices: [
    {
      id: 'i1',
      invoiceNo: '2001',
      invoiceDate: '2026-10-01',
      dueDate: '2026-11-01',
      total: 10_000,
      balance: 10_000,
    },
    {
      id: 'i2',
      invoiceNo: '2002',
      invoiceDate: '2026-11-01',
      dueDate: '2026-12-01',
      total: 5_000,
      balance: 5_000,
    },
  ],
  voided: false,
  ...over,
});

function open(d: PaymentDetail) {
  vi.spyOn(mockSource, 'payment').mockResolvedValue(d);
  return renderRoute(() => <ReceivePaymentEditPage />, { routePath: '/payments/$id', url: '/payments/p1' });
}

const pay = (no: string) => screen.getByLabelText(`Payment for invoice ${no}`);

describe('<ReceivePaymentEditPage /> (M8 P6 follow-ups)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tabbing through an unchanged Amount received keeps the saved split', async () => {
    const user = userEvent.setup();
    open(detail());
    const amount = await screen.findByLabelText('Amount received');
    await user.click(amount);
    await user.tab();
    expect(pay('2001')).toHaveValue('10.00');
    expect(pay('2002')).toHaveValue('50.00');

    // Reformatting the same value ("60" for "60.00") is not a change either.
    await user.clear(amount);
    await user.type(amount, '60');
    await user.tab();
    expect(pay('2001')).toHaveValue('10.00');
    expect(pay('2002')).toHaveValue('50.00');
  });

  it('a changed Amount received is spread oldest first again', async () => {
    const user = userEvent.setup();
    open(detail());
    const amount = await screen.findByLabelText('Amount received');
    await user.clear(amount);
    await user.type(amount, '70');
    await user.tab();
    expect(pay('2001')).toHaveValue('70.00');
    expect(pay('2002')).toHaveValue('');
  });

  it('edit mode offers Save and close but not Save and new', async () => {
    open(detail());
    expect(await screen.findByRole('button', { name: 'Save and close' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and new' })).not.toBeInTheDocument();
  });

  it('opens read-only with a notice when the void status could not be checked', async () => {
    open(detail({ voidUnknown: true }));
    expect(await screen.findByText(/couldn’t check whether this payment was voided/i)).toBeInTheDocument();
    expect(pay('2001')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Save and close' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More/ })).not.toBeInTheDocument();
  });

  it('a read-only payment locks its header fields and never re-spreads the split', async () => {
    const user = userEvent.setup();
    open(detail({ voided: true }));
    const amount = await screen.findByLabelText('Amount received');
    expect(amount).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Payment date')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Reference no.')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Memo')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Deposit to')).toBeDisabled();
    await user.type(amount, '9');
    await user.tab();
    expect(amount).toHaveValue('60.00');
    expect(pay('2001')).toHaveValue('10.00');
    expect(pay('2002')).toHaveValue('50.00');
  });

  it('a locked row (invoice not returned) stays read-only and keeps its part when the amount is spread', async () => {
    const user = userEvent.setup();
    const d = detail();
    d.invoices[1] = { ...d.invoices[1]!, invoiceNo: '2002', locked: true };
    open(d);
    const amount = await screen.findByLabelText('Amount received');
    expect(pay('2002')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Apply to invoice 2002')).toBeDisabled();
    await user.clear(amount);
    await user.type(amount, '80');
    await user.tab();
    await waitFor(() => expect(pay('2001')).toHaveValue('30.00'));
    expect(pay('2002')).toHaveValue('50.00');
  });
});
