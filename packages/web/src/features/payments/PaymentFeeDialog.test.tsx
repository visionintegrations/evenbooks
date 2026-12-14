import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type { OnlineFee, OnlinePayment } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import type * as Permissions from '@/lib/permissions';
import { PaymentFeeAction, hasFeeDocument } from './PaymentFeeDialog';

const source = {
  onlineFees: vi.fn(),
  voidOnlineFee: vi.fn(),
  accounts: vi.fn(),
};
vi.mock('@/data/source', () => ({ ds: () => source }));

let allowed = true;
vi.mock('@/lib/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof Permissions>()),
  useCan: () => (subject: string, action: string) =>
    allowed && subject === 'PaymentReceive' && action === 'Delete',
}));

const pay = (over: Partial<OnlinePayment> = {}): OnlinePayment => ({
  id: '12',
  paymentReceivedId: '40',
  invoiceId: '9',
  customerId: '5',
  status: 'refunded',
  received: 20000,
  refunded: 20000,
  refundable: 0,
  refundState: 'full',
  fee: 320,
  feeStatus: 'posted',
  providerEnabled: true,
  reviewReason: null,
  ...over,
});

const fee = (over: Partial<OnlineFee> = {}): OnlineFee => ({
  id: '3',
  intentId: '12',
  feeAccountId: '60',
  amount: 320,
  feeDate: '2026-12-13',
  voided: false,
  voidedAt: null,
  voidReason: null,
  ...over,
});

let client: QueryClient;
function renderAction(payment: OnlinePayment | undefined) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <PaymentFeeAction payment={payment} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Processing fee' }));
  const dialog = await screen.findByRole('dialog', { name: 'Processing fee' });
  await screen.findByTestId('fee-amount');
  return dialog;
}

const voidButton = () => screen.getByRole('button', { name: 'Void fee' });

describe('Processing fee action and dialog (M7e)', () => {
  beforeEach(() => {
    allowed = true;
    Object.values(source).forEach((f) => f.mockReset());
    source.onlineFees.mockResolvedValue([fee()]);
    source.accounts.mockResolvedValue([{ id: '60', name: 'Merchant fees' }]);
  });

  it('only offers the action for payments that have a fee document, even when fully refunded', () => {
    expect(hasFeeDocument(pay())).toBe(true);
    expect(hasFeeDocument(pay({ feeStatus: 'voided' }))).toBe(true);
    expect(hasFeeDocument(pay({ feeStatus: 'on_deposit' }))).toBe(false);
    expect(hasFeeDocument(pay({ feeStatus: null }))).toBe(false);
    expect(hasFeeDocument(undefined)).toBe(false);
    const first = renderAction(pay({ feeStatus: 'zero' }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    first.unmount();
    renderAction(pay());
    expect(screen.getByRole('button', { name: 'Processing fee' })).toBeInTheDocument();
  });

  it('shows the fee read-only, without a Void button, when the role cannot undo received money', async () => {
    allowed = false;
    renderAction(pay());
    const dialog = await openDialog();
    expect(screen.getByTestId('fee-amount')).toHaveTextContent('$3.20');
    expect(dialog).toHaveTextContent('12/13/2026');
    expect(await screen.findByText('Merchant fees')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void fee' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Reason (optional)')).not.toBeInTheDocument();
  });

  it('voids the fee with the trimmed reason and refreshes the fee and payment lists', async () => {
    source.voidOnlineFee.mockResolvedValue(
      fee({ voided: true, voidedAt: '2026-12-14 10:00:00', voidReason: 'Charged twice' }),
    );
    renderAction(pay());
    await openDialog();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: ' Charged twice ' } });
    fireEvent.click(voidButton());
    expect(await screen.findByText('Processing fee voided')).toBeInTheDocument();
    expect(source.voidOnlineFee).toHaveBeenCalledWith('3', 'Charged twice');
    const keys = invalidate.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
    expect(keys).toEqual(
      expect.arrayContaining([
        JSON.stringify(['online-payments', 'fees', '12']),
        JSON.stringify(['online-payments', 'refundable']),
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows a voided fee with its date and reason and no Void button', async () => {
    source.onlineFees.mockResolvedValue([
      fee({ voided: true, voidedAt: '2026-12-14 10:00:00', voidReason: 'Charged twice' }),
    ]);
    renderAction(pay({ feeStatus: 'voided' }));
    const dialog = await openDialog();
    expect(screen.getByTestId('fee-status')).toHaveTextContent('Voided on 12/14/2026');
    expect(dialog).toHaveTextContent('Charged twice');
    expect(screen.queryByRole('button', { name: 'Void fee' })).not.toBeInTheDocument();
  });

  it.each([
    ['PAYMENT_FEE_PERIOD_CLOSED', 409, /closed period\. Record a journal entry in an open period/],
    ['PAYMENT_FEE_RECONCILED', 409, /bank reconciliation\. Undo that reconciliation first/],
    ['PAYMENT_FEE_MATCHED', 409, /matched to a bank transaction\. Undo that match first/],
    ['PAYMENT_FEE_NOT_FOUND', 404, /couldn’t void the fee\. Try again/],
    ['', 500, /couldn’t void the fee\. Try again/],
  ])('shows %s inline and keeps the dialog open', async (code, status, text) => {
    source.voidOnlineFee.mockRejectedValue(new ApiError('engine text', status, code ? [code] : []));
    renderAction(pay());
    await openDialog();
    fireEvent.click(voidButton());
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(voidButton()).toBeEnabled();
  });

  it('refetches an already voided fee and shows it as voided', async () => {
    source.voidOnlineFee.mockRejectedValue(new ApiError('x', 409, ['PAYMENT_FEE_ALREADY_VOIDED']));
    renderAction(pay());
    await openDialog();
    source.onlineFees.mockResolvedValue([fee({ voided: true, voidedAt: '2026-12-14 09:00:00' })]);
    fireEvent.click(voidButton());
    await waitFor(() => expect(screen.getByTestId('fee-status')).toHaveTextContent('Voided on 12/14/2026'));
    expect(screen.queryByRole('button', { name: 'Void fee' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps clicks inside the dialog from reaching the table row', async () => {
    const rowClick = vi.fn();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <div onClick={rowClick}>
            <PaymentFeeAction payment={pay()} />
          </div>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(rowClick).not.toHaveBeenCalled();
  });
});
