import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type { OnlinePayment } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import type * as Permissions from '@/lib/permissions';
import { OnlineRefundAction } from './RefundOnlinePaymentDialog';

const source = {
  onlineRefunds: vi.fn(),
  onlineFees: vi.fn(),
  onlinePayments: vi.fn(),
  refundOnlinePayment: vi.fn(),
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
  status: 'succeeded',
  received: 20000,
  refunded: 5000,
  refundable: 15000,
  refundState: 'partial',
  fee: 320,
  feeStatus: 'posted',
  providerEnabled: true,
  reviewReason: null,
  ...over,
});

function renderAction(payment: OnlinePayment | undefined) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <OnlineRefundAction payment={payment} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
  return screen.findByRole('dialog', { name: 'Refund online payment' });
}

describe('Refund action and dialog (M7d)', () => {
  beforeEach(() => {
    allowed = true;
    Object.values(source).forEach((f) => f.mockReset());
    source.onlineRefunds.mockResolvedValue([
      {
        id: '31',
        amount: 5000,
        status: 'succeeded',
        kind: 'document',
        reason: null,
        reviewReason: null,
        source: 'app',
        refundDate: '2026-12-14',
        createdAt: null,
      },
    ]);
    source.onlineFees.mockResolvedValue([
      {
        id: '3',
        intentId: '12',
        feeAccountId: '60',
        amount: 320,
        feeDate: '2026-12-13',
        voided: false,
        voidedAt: null,
        voidReason: null,
      },
    ]);
    source.accounts.mockResolvedValue([]);
  });

  it('renders nothing for a payment that was not paid online or a role that cannot refund', () => {
    const first = renderAction(undefined);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    first.unmount();
    allowed = false;
    renderAction(pay());
    expect(screen.queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
  });

  it('is disabled with a hint when the provider is not set up', () => {
    renderAction(pay({ providerEnabled: false }));
    const btn = screen.getByRole('button', { name: 'Refund' });
    expect(btn).toBeDisabled();
    expect(btn.parentElement).toHaveAttribute('title', expect.stringMatching(/isn’t set up on this server/));
  });

  it('shows "Refund in progress" disabled while a refund is in flight', () => {
    renderAction(pay({ status: 'refunding' }));
    expect(screen.getByRole('button', { name: 'Refund in progress' })).toBeDisabled();
  });

  it('defaults to the refundable balance and lists earlier refunds and the fee', async () => {
    renderAction(pay());
    const dialog = await openDialog();
    expect(screen.getByLabelText('Amount')).toHaveValue('150.00');
    expect(screen.getByTestId('refundable')).toHaveTextContent('$150.00');
    expect(dialog).toHaveTextContent('Recorded as an expense');
    expect(await screen.findByRole('table', { name: 'Refunds so far' })).toHaveTextContent('$50.00');
    expect(screen.getByRole('button', { name: 'Refund $150.00' })).toBeEnabled();
  });

  it('opens the processing fee from its line with Void fee (M7e)', async () => {
    renderAction(pay());
    await openDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Void fee' }));
    const feeDialog = await screen.findByRole('dialog', { name: 'Processing fee' });
    expect(await within(feeDialog).findByTestId('fee-amount')).toHaveTextContent('$3.20');
    expect(within(feeDialog).getByRole('button', { name: 'Void fee' })).toBeEnabled();
  });

  it('checks the amount before calling the engine', async () => {
    renderAction(pay());
    await openDialog();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '150.01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refund $150.01' }));
    expect(await screen.findByText('You can refund at most $150.00.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    expect(await screen.findByText('Enter an amount more than zero.')).toBeInTheDocument();
    expect(source.refundOnlinePayment).not.toHaveBeenCalled();
  });

  it('sends a partial refund with the reason and confirms it', async () => {
    source.refundOnlinePayment.mockResolvedValue({
      payment: pay({ refunded: 10000, refundable: 10000 }),
      refund: { id: '32', amount: 5000, status: 'succeeded', kind: 'document', source: 'app' },
    });
    renderAction(pay());
    await openDialog();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: ' Wrong size ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refund $50.00' }));
    expect(await screen.findByText('Refund of $50.00 sent')).toBeInTheDocument();
    expect(source.refundOnlinePayment).toHaveBeenCalledWith('12', { amount: 5000, reason: 'Wrong size' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps clicks inside the dialog from reaching the table row', async () => {
    const rowClick = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <div onClick={rowClick}>
            <OnlineRefundAction payment={pay()} />
          </div>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await openDialog();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByLabelText('Amount'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('shows the provider refusal and keeps the dialog open', async () => {
    source.refundOnlinePayment.mockRejectedValue(
      new ApiError(
        'The payment provider didn’t accept the refund. Nothing was changed; try again later.',
        502,
        ['PAYMENT_REFUND_FAILED'],
      ),
    );
    renderAction(pay());
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Refund $150.00' }));
    expect(await screen.findByText(/didn’t accept the refund/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('refetches and shows the new balance when the balance moved', async () => {
    source.refundOnlinePayment.mockRejectedValue(
      new ApiError(
        'That is more than is left to refund on this payment.',
        409,
        ['PAYMENT_REFUND_EXCEEDS_BALANCE'],
        {
          amount: 'That is more than is left to refund on this payment.',
        },
      ),
    );
    source.onlinePayments.mockResolvedValue([pay({ refunded: 17000, refundable: 3000 })]);
    renderAction(pay());
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Refund $150.00' }));
    expect(
      await screen.findByText('That is more than is left to refund on this payment.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('refundable')).toHaveTextContent('$30.00'));
    expect(screen.getByLabelText('Amount')).toHaveValue('30.00');
  });
});
