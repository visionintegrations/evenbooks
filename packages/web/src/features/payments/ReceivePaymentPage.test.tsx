import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Customer, PaymentDetail } from '@/data/types';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ReceivePaymentEditPage, ReceivePaymentPage } from './ReceivePaymentPage';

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

describe('<ReceivePaymentPage /> for a foreign customer (M8-FX slice 3)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says the amounts in the customer’s currency and forgets a typed rate on Save and new', async () => {
    resetMockState();
    const eurCustomer = {
      id: 'c-eur',
      displayName: 'Atelier Rivoli',
      active: true,
      currency: 'EUR',
    } as Customer;
    vi.spyOn(mockSource, 'customers').mockResolvedValue([eurCustomer]);
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    vi.spyOn(mockSource, 'exchangeRates').mockResolvedValue([
      { id: 'r1', currencyCode: 'EUR', date: '2026-01-01', rate: '1.1', source: 'manual' },
    ]);
    vi.spyOn(mockSource, 'openInvoices').mockResolvedValue([
      {
        id: 'i9',
        invoiceNo: '3001',
        invoiceDate: '2026-11-01',
        dueDate: '2026-12-01',
        total: 100_000,
        balance: 100_000,
      },
    ]);
    const save = vi
      .spyOn(mockSource, 'savePayment')
      .mockResolvedValue({ id: 'p9', paymentNo: 'PR-9' } as never);
    const user = userEvent.setup();
    renderRoute(() => <ReceivePaymentPage />, {
      routePath: '/payments/new',
      url: '/payments/new?customerId=c-eur',
    });
    const rate = await screen.findByLabelText('Exchange rate', { exact: true });
    await waitFor(() => expect(rate).toHaveValue('1.1'));
    await user.clear(rate);
    await user.type(rate, '1.25');
    const amount = screen.getByLabelText('Amount received');
    await user.type(amount, '1200');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Save and new' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toMatchObject({
      customerId: 'c-eur',
      amount: 120_000,
      exchangeRate: '1.25',
    });
    // €1,200 received on a €1,000 invoice: both in euros, never "$".
    expect(
      await screen.findByText(/^Payment PR-9 of €1,200\.00 saved\. €200\.00 kept as credit\./),
    ).toBeInTheDocument();

    // The blank form, same customer again: the stored rate, not the one typed for the last payment.
    const customer = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(customer);
    await user.type(customer, 'Atelier');
    await user.click(await screen.findByRole('option', { name: /Atelier Rivoli/ }));
    await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.1'));
  });

  it('Clear payment forgets a typed rate and takes the stored rate again', async () => {
    resetMockState();
    vi.spyOn(mockSource, 'customers').mockResolvedValue([
      { id: 'c-eur', displayName: 'Atelier Rivoli', active: true, currency: 'EUR' } as Customer,
    ]);
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    vi.spyOn(mockSource, 'exchangeRates').mockResolvedValue([
      { id: 'r1', currencyCode: 'EUR', date: '2026-01-01', rate: '1.1', source: 'manual' },
    ]);
    vi.spyOn(mockSource, 'openInvoices').mockResolvedValue([]);
    const user = userEvent.setup();
    renderRoute(() => <ReceivePaymentPage />, {
      routePath: '/payments/new',
      url: '/payments/new?customerId=c-eur',
    });
    const rate = await screen.findByLabelText('Exchange rate', { exact: true });
    await waitFor(() => expect(rate).toHaveValue('1.1'));
    await user.clear(rate);
    await user.type(rate, '1.25');
    expect(rate).toHaveValue('1.25');
    await user.click(screen.getByRole('button', { name: 'Clear payment' }));
    await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.1'));
  });
});

describe('<ReceivePaymentPage /> fx-3b', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a foreign payment lists the FX open invoices with their home balance and previews the gain', async () => {
    resetMockState();
    vi.spyOn(mockSource, 'customers').mockResolvedValue([
      { id: 'c-eur', displayName: 'Atelier Rivoli', active: true, currency: 'EUR' } as Customer,
    ]);
    vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({ enabled: true, baseCurrency: 'USD', inUse: true });
    vi.spyOn(mockSource, 'resolveExchangeRate').mockResolvedValue('1.2');
    const open = vi.spyOn(mockSource, 'fxOpenDocuments').mockResolvedValue([
      {
        id: 'i9',
        number: '3001',
        date: '2026-11-01',
        dueDate: '2026-12-01',
        total: 100_000,
        due: 100_000,
        currency: 'EUR',
        exchangeRate: '1.1',
        dueHome: 110_000,
      },
    ]);
    const upstream = vi.spyOn(mockSource, 'openInvoices');
    const preview = vi.spyOn(mockSource, 'paymentFxPreview').mockResolvedValue({
      exchangeRate: '1.2',
      currency: 'EUR',
      gainLoss: { amount: 10_000, currency: 'USD' },
    });
    renderRoute(() => <ReceivePaymentPage />, {
      routePath: '/payments/new',
      url: '/payments/new?customerId=c-eur&invoiceId=i9',
    });
    expect(await screen.findByTestId('balance-home')).toHaveTextContent('$1,100.00');
    expect(open).toHaveBeenCalledWith('receive', { contactId: 'c-eur', currency: 'EUR' });
    expect(upstream).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.2'));
    expect(await screen.findByTestId('gain-loss-preview', {}, { timeout: 3000 })).toHaveTextContent(
      'Exchange gain on this payment: $100.00',
    );
    expect(preview.mock.calls.at(-1)![0]).toMatchObject({
      kind: 'receive',
      input: {
        customerId: 'c-eur',
        amount: 100_000,
        exchangeRate: '1.2',
        entries: [{ invoiceId: 'i9', amount: 100_000 }],
      },
    });
  });

  it('a failed multi-currency settings call does not hold up the upstream list', async () => {
    resetMockState();
    vi.spyOn(mockSource, 'fxSettings').mockRejectedValue(new Error('settings unavailable'));
    const fxOpen = vi.spyOn(mockSource, 'fxOpenDocuments');
    vi.spyOn(mockSource, 'openInvoices').mockResolvedValue([
      {
        id: 'i1',
        invoiceNo: '1001',
        invoiceDate: '2026-11-01',
        dueDate: '2026-12-01',
        total: 5_000,
        balance: 5_000,
      },
    ]);
    const customers = await mockSource.customers();
    renderRoute(() => <ReceivePaymentPage />, {
      routePath: '/payments/new',
      url: `/payments/new?customerId=${customers[0]!.id}&invoiceId=i1`,
    });
    expect(await screen.findByLabelText('Payment for invoice 1001')).toHaveValue('50.00');
    expect(screen.queryByTestId('foreign-currency')).toBeNull();
    expect(fxOpen).not.toHaveBeenCalled();
  });

  it('multi-currency off: the upstream list, no FX calls, no home column, no currency box', async () => {
    resetMockState();
    const fxOpen = vi.spyOn(mockSource, 'fxOpenDocuments');
    const preview = vi.spyOn(mockSource, 'paymentFxPreview');
    const resolve = vi.spyOn(mockSource, 'resolveExchangeRate');
    vi.spyOn(mockSource, 'openInvoices').mockResolvedValue([
      {
        id: 'i1',
        invoiceNo: '1001',
        invoiceDate: '2026-11-01',
        dueDate: '2026-12-01',
        total: 5_000,
        balance: 5_000,
      },
    ]);
    const customers = await mockSource.customers();
    renderRoute(() => <ReceivePaymentPage />, {
      routePath: '/payments/new',
      url: `/payments/new?customerId=${customers[0]!.id}&invoiceId=i1`,
    });
    expect(await screen.findByLabelText('Payment for invoice 1001')).toHaveValue('50.00');
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.queryByTestId('balance-home')).toBeNull();
    expect(screen.queryByTestId('foreign-currency')).toBeNull();
    expect(screen.queryByTestId('gain-loss-preview')).toBeNull();
    expect(fxOpen).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});
