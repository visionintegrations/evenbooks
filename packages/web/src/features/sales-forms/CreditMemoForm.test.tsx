import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import type { CreditMemo } from '@/data/sales-forms';
import type * as Permissions from '@/lib/permissions';
import { renderRoute } from '@/test/render-route';
import { CreditMemoNewPage, CreditMemoViewPage } from './SalesFormPage';

/** P4d credit memo screen: create, apply to invoices, give a refund, Applied-to history and void. */
const source = {
  createCreditMemo: vi.fn(),
  creditMemo: vi.fn(),
  creditMemoActivity: vi.fn(),
  applyCreditMemo: vi.fn(),
  removeCreditApplication: vi.fn(),
  refundCreditMemo: vi.fn(),
  voidCreditRefund: vi.fn(),
  voidCreditMemo: vi.fn(),
};
let keySeq = 0;
vi.mock('@/data/sales-forms', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sfs: () => source,
  newIdempotencyKey: () => `key-${++keySeq}`,
}));

vi.mock('@/data/queries', () => ({
  SALES_KEYS: [['invoices']],
  q: {
    baseCurrency: () => ({ queryKey: ['base-currency'], queryFn: async () => 'USD' }),
    // Settings → Sales (G39).
    preferences: () => ({
      queryKey: ['settings', 'preferences'],
      queryFn: async () => ({
        creditMemoAutoNumber: true,
        creditMemoPrefix: 'CN-',
        creditMemoNextNumber: '00031',
        creditMemoMessage: 'Credit for the returned items.',
      }),
    }),
    customers: () => ({
      queryKey: ['customers'],
      queryFn: async () => [
        { id: 'c1', displayName: 'Harbor Kayaks', email: 'desk@harbor.example', billingAddress: '1 Dock St' },
      ],
    }),
    products: () => ({
      queryKey: ['products'],
      queryFn: async () => [
        { id: 'p1', name: 'Kayak tour', sku: '', rate: 5000, description: 'Two hours', taxable: true },
      ],
    }),
    taxRates: () => ({
      queryKey: ['tax'],
      queryFn: async () => [{ id: 't8', label: 'State (8%)', rate: 8 }],
    }),
    depositAccounts: () => ({
      queryKey: ['dep'],
      queryFn: async () => [
        { id: 'uf', name: 'Undeposited Funds', isUndepositedFunds: true },
        { id: 'chk', name: 'Checking', isUndepositedFunds: false },
      ],
    }),
    accounts: () => ({
      queryKey: ['acc'],
      queryFn: async () => [
        { id: 'chk', name: 'Checking', accountType: 'bank', active: true, balance: 500_000 },
        { id: 'card', name: 'Visa', accountType: 'credit-card', active: true, balance: 0 },
        { id: 'uf', name: 'Undeposited Funds', accountType: 'cash', active: true, balance: 0 },
      ],
    }),
    openInvoices: () => ({
      queryKey: ['open-invoices'],
      queryFn: async () => [
        {
          id: 'i2',
          invoiceNo: '1002',
          invoiceDate: '2026-12-02',
          dueDate: '2027-01-01',
          total: 4_000,
          balance: 4_000,
        },
        {
          id: 'i1',
          invoiceNo: '1001',
          invoiceDate: '2026-11-01',
          dueDate: '2026-12-01',
          total: 1_000,
          balance: 1_000,
        },
      ],
    }),
    dimensions: () => ({
      queryKey: ['dims'],
      queryFn: async () => ({
        classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
        locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
      }),
    }),
  },
}));

vi.mock('@/lib/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof Permissions>()),
  useCan: () => () => true,
}));

const saved: CreditMemo = {
  id: '30',
  customerId: 'c1',
  customerName: 'Harbor Kayaks',
  date: '2026-12-14',
  number: 'CN-30',
  lines: [{ productId: 'p1', description: 'Two hours', qty: 1, rate: 50, taxRateId: null, amount: 5_000 }],
  discount: null,
  message: '',
  memo: '',
  paymentMethod: null,
  classId: null,
  locationId: null,
  total: 5_000,
  remaining: 3_000,
  voided: false,
};

describe('<SalesFormPage kind="credit-memo" />', () => {
  beforeEach(() => {
    Object.values(source).forEach((f) => f.mockReset());
    source.creditMemo.mockResolvedValue(saved);
    source.creditMemoActivity.mockResolvedValue({ applied: [], refunds: [] });
    keySeq = 0;
  });

  it('saves a new credit memo once, with no account or payment method fields', async () => {
    source.createCreditMemo.mockResolvedValue({ ...saved, number: 'CN-31' });
    const user = userEvent.setup();
    renderRoute(() => <CreditMemoNewPage />, {
      routePath: '/credit-memos/new',
      url: '/credit-memos/new?customerId=c1',
    });
    await screen.findByLabelText('Credit memo date');
    // G39: number and message start from Settings → Sales.
    expect(screen.getByLabelText('Credit memo no.')).toHaveValue('CN-00031');
    expect(screen.getByLabelText('Message on credit memo')).toHaveValue('Credit for the returned items.');
    expect(screen.queryByLabelText('Payment method')).toBeNull();
    expect(screen.queryByLabelText('Deposit to')).toBeNull();
    expect(screen.getAllByText('Total credit').length).toBeGreaterThan(0);
    const product = screen.getByRole('combobox', { name: 'Product or service, line 1' });
    await user.click(product);
    await user.type(product, 'Kayak');
    await user.click(await screen.findByRole('option', { name: /Kayak tour/ }));
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(source.createCreditMemo).toHaveBeenCalledTimes(1));
    const [input, key] = source.createCreditMemo.mock.calls[0]!;
    expect(key).toBe('key-1');
    expect(input).toMatchObject({ customerId: 'c1', paymentMethod: null, number: 'CN-00031' });
    expect(input.lines).toHaveLength(1);
  });

  it('G39: a saved credit memo keeps its own number and message, not the Settings defaults', async () => {
    source.creditMemo.mockResolvedValue({ ...saved, message: 'Damaged on delivery.' });
    renderRoute(() => <CreditMemoViewPage />, { routePath: '/credit-memos/$id', url: '/credit-memos/30' });
    expect(await screen.findByLabelText('Message on credit memo')).toHaveValue('Damaged on delivery.');
    expect(screen.getByText('CN-30')).toBeInTheDocument();
    expect(screen.queryByText('CN-00031')).toBeNull();
  });

  it('applies the credit left to the oldest invoice first', async () => {
    source.applyCreditMemo.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRoute(() => <CreditMemoViewPage />, { routePath: '/credit-memos/$id', url: '/credit-memos/30' });
    expect(await screen.findByText('Credit remaining')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Apply to invoices' }));
    // 30.00 left: invoice 1001 (oldest due, 10.00) first, then 20.00 on 1002.
    expect(await screen.findByLabelText('Credit for invoice 1001')).toHaveValue('10.00');
    expect(screen.getByLabelText('Credit for invoice 1002')).toHaveValue('20.00');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(source.applyCreditMemo).toHaveBeenCalledWith(
        '30',
        [
          { invoiceId: 'i2', amount: 2_000 },
          { invoiceId: 'i1', amount: 1_000 },
        ],
        expect.any(String),
      ),
    );
  });

  it('refuses a refund above the credit left, then records one from a bank account', async () => {
    source.refundCreditMemo.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRoute(() => <CreditMemoViewPage />, { routePath: '/credit-memos/$id', url: '/credit-memos/30' });
    await screen.findByText('Credit remaining');
    await user.click(screen.getByRole('button', { name: /More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Give a refund' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('option', { name: 'Undeposited Funds' })).toBeNull();
    const amount = within(dialog).getByLabelText('Amount');
    await user.clear(amount);
    await user.type(amount, '31');
    await user.click(within(dialog).getByRole('button', { name: 'Record refund' }));
    expect(await within(dialog).findByText(/more than the credit left/)).toBeInTheDocument();
    await user.clear(amount);
    await user.type(amount, '24');
    await user.click(within(dialog).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(source.refundCreditMemo).toHaveBeenCalledTimes(1));
    expect(source.refundCreditMemo.mock.calls[0]![1]).toMatchObject({ accountId: 'chk', amount: 2_400 });
    expect(source.refundCreditMemo.mock.calls[0]![2]).toEqual(expect.any(String));
  });

  it('lists where the credit went; a blocked void leads to Remove', async () => {
    source.creditMemoActivity.mockResolvedValue({
      applied: [{ id: '7', invoiceId: 'i1', invoiceNo: '1001', amount: 2_000 }],
      refunds: [],
    });
    source.voidCreditMemo.mockRejectedValue(
      new ApiError('The credit note is refunded or applied to invoices. Remove those first.', 400, [
        'DOCUMENT_HAS_DEPENDANTS',
      ]),
    );
    source.removeCreditApplication.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRoute(() => <CreditMemoViewPage />, { routePath: '/credit-memos/$id', url: '/credit-memos/30' });
    await screen.findByRole('table', { name: 'Credit applied to' });
    await user.click(screen.getByRole('button', { name: /More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Void' }));
    await user.click(screen.getByRole('button', { name: 'Void credit memo' }));
    await user.click(await screen.findByRole('button', { name: 'Show where it’s applied' }));
    await user.click(screen.getByRole('button', { name: 'Remove credit from invoice 1001' }));
    await waitFor(() => expect(source.removeCreditApplication).toHaveBeenCalledWith('7'));
  });
});
