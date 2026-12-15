import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RefundReceipt } from '@/data/sales-forms';
import { mockSource } from '@/mocks/api';
import type * as Permissions from '@/lib/permissions';
import { renderRoute } from '@/test/render-route';
import {
  RefundReceiptNewPage,
  RefundReceiptViewPage,
  SalesReceiptNewPage,
  SalesReceiptViewPage,
} from './SalesFormPage';

const source = {
  createSalesReceipt: vi.fn(),
  createRefundReceipt: vi.fn(),
  refundReceipt: vi.fn(),
  salesReceipt: vi.fn(),
  editRefundReceipt: vi.fn(),
  voidRefundReceipt: vi.fn(),
  voidSalesReceipt: vi.fn(),
};
let keySeq = 0;
/** Settings → Sales (G39); tests change it before rendering. */
const prefs = vi.hoisted(() => ({
  fail: false,
  value: {
    receiptAutoNumber: true,
    receiptPrefix: 'REC-',
    receiptNextNumber: '00007',
    receiptMessage: 'Thanks for shopping with us.',
  } as Record<string, unknown>,
}));
/** M8-FX: the test customer's currency (undefined = home). */
const cust = vi.hoisted(() => ({ currency: undefined as string | undefined }));
vi.mock('@/data/sales-forms', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sfs: () => source,
  newIdempotencyKey: () => `key-${++keySeq}`,
}));

vi.mock('@/data/queries', () => ({
  q: {
    baseCurrency: () => ({ queryKey: ['base-currency'], queryFn: async () => 'USD' }),
    preferences: () => ({
      queryKey: ['settings', 'preferences'],
      queryFn: async () => {
        if (prefs.fail) throw new Error('settings down');
        return { ...prefs.value };
      },
    }),
    customers: () => ({
      queryKey: ['customers'],
      queryFn: async () => [
        {
          id: 'c1',
          displayName: 'Harbor Kayaks',
          email: 'desk@harbor.example',
          billingAddress: '1 Dock St',
          ...(cust.currency ? { currency: cust.currency } : {}),
        },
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

const saved: RefundReceipt = {
  id: '4',
  customerId: 'c1',
  customerName: 'Harbor Kayaks',
  date: '2026-12-14',
  number: 'CN-4',
  lines: [{ productId: 'p1', description: 'Two hours', qty: 2, rate: 50, taxRateId: 't8', amount: 10_000 }],
  discount: null,
  message: '',
  memo: '',
  paymentMethod: 'check',
  classId: null,
  locationId: null,
  total: 10_800,
  voided: false,
  refundAccountId: 'chk',
  checkNumber: '1001',
};

describe('<SalesFormPage />', () => {
  beforeEach(() => {
    Object.values(source).forEach((f) => f.mockReset());
    keySeq = 0;
    prefs.fail = false;
    prefs.value = {
      receiptAutoNumber: true,
      receiptPrefix: 'REC-',
      receiptNextNumber: '00007',
      receiptMessage: 'Thanks for shopping with us.',
    };
  });

  it('G39: a new sales receipt starts with the next number and default message from Settings', async () => {
    source.createSalesReceipt.mockResolvedValue({
      receipt: { ...saved, number: 'REC-00007' },
      paymentDetailsSaved: true,
    });
    const user = userEvent.setup();
    renderRoute(() => <SalesReceiptNewPage />, {
      routePath: '/sales-receipts/new',
      url: '/sales-receipts/new?customerId=c1',
    });
    expect(await screen.findByLabelText('Sales receipt no.')).toHaveValue('REC-00007');
    expect(screen.getByLabelText('Message on receipt')).toHaveValue('Thanks for shopping with us.');
    const product = screen.getByRole('combobox', { name: 'Product or service, line 1' });
    await user.click(product);
    await user.type(product, 'Kayak');
    await user.click(await screen.findByRole('option', { name: /Kayak tour/ }));
    // Save and new: the engine moved the number on, so the blank form shows the new next number.
    prefs.value = { ...prefs.value, receiptNextNumber: '00008' };
    await user.click(screen.getByRole('button', { name: /Save and new/ }));
    await waitFor(() => expect(source.createSalesReceipt).toHaveBeenCalledTimes(1));
    expect(source.createSalesReceipt.mock.calls[0]![0]).toMatchObject({
      number: 'REC-00007',
      message: 'Thanks for shopping with us.',
    });
    await waitFor(() => expect(screen.getByLabelText('Sales receipt no.')).toHaveValue('REC-00008'));
  });

  it('G39: if the settings re-read after Save and new fails, the number is blank and the message kept', async () => {
    source.createSalesReceipt.mockResolvedValue({
      receipt: { ...saved, number: 'REC-00007' },
      paymentDetailsSaved: true,
    });
    const user = userEvent.setup();
    renderRoute(() => <SalesReceiptNewPage />, {
      routePath: '/sales-receipts/new',
      url: '/sales-receipts/new?customerId=c1',
    });
    expect(await screen.findByLabelText('Sales receipt no.')).toHaveValue('REC-00007');
    const product = screen.getByRole('combobox', { name: 'Product or service, line 1' });
    await user.click(product);
    await user.type(product, 'Kayak');
    await user.click(await screen.findByRole('option', { name: /Kayak tour/ }));
    prefs.fail = true;
    await user.click(screen.getByRole('button', { name: /Save and new/ }));
    await waitFor(() => expect(source.createSalesReceipt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('Sales receipt no.')).toHaveValue(''));
    expect(screen.getByLabelText('Message on receipt')).toHaveValue('Thanks for shopping with us.');
  });

  it('G39: a saved sales receipt keeps its own number and message, not the Settings defaults', async () => {
    source.salesReceipt.mockResolvedValue({
      ...saved,
      id: '5',
      number: 'REC-00003',
      message: 'Paid at the counter.',
      depositAccountId: 'uf',
      referenceNo: '',
    });
    renderRoute(() => <SalesReceiptViewPage />, {
      routePath: '/sales-receipts/$id',
      url: '/sales-receipts/5',
    });
    expect(await screen.findByLabelText('Message on receipt')).toHaveValue('Paid at the counter.');
    expect(screen.getByText('REC-00003')).toBeInTheDocument();
    expect(screen.queryByText('REC-00007')).toBeNull();
  });

  it('G39: with custom receipt numbers the number starts blank; refund receipts never use these settings', async () => {
    prefs.value = { ...prefs.value, receiptAutoNumber: false };
    const view = renderRoute(() => <SalesReceiptNewPage />, { routePath: '/sales-receipts/new' });
    expect(await screen.findByLabelText('Sales receipt no.')).toHaveValue('');
    expect(screen.getByLabelText('Message on receipt')).toHaveValue('Thanks for shopping with us.');
    view.unmount();
    renderRoute(() => <RefundReceiptNewPage />, { routePath: '/refund-receipts/new' });
    expect(await screen.findByLabelText('Refund receipt no.')).toHaveValue('');
    expect(screen.getByLabelText('Message on refund receipt')).toHaveValue('');
  });

  it('shows Check no. only when Refund from is a bank account, and never lists Undeposited Funds', async () => {
    const user = userEvent.setup();
    renderRoute(() => <RefundReceiptNewPage />, { routePath: '/refund-receipts/new' });
    const account = await screen.findByLabelText('Refund from');
    expect(screen.queryByRole('option', { name: /Undeposited Funds/ })).toBeNull();
    expect(screen.queryByLabelText('Check no.')).toBeNull();
    await user.selectOptions(account, 'chk');
    expect(screen.getByLabelText('Check no.')).toBeInTheDocument();
    await user.selectOptions(account, 'card');
    expect(screen.queryByLabelText('Check no.')).toBeNull();
  });

  it('saves a sales receipt once with one idempotency key and says when the payment method was not stored', async () => {
    source.createSalesReceipt.mockResolvedValue({
      receipt: { ...saved, number: 'SR-9' },
      paymentDetailsSaved: false,
    });
    const user = userEvent.setup();
    renderRoute(() => <SalesReceiptNewPage />, {
      routePath: '/sales-receipts/new',
      url: '/sales-receipts/new?customerId=c1',
    });
    await screen.findByLabelText('Deposit to');
    const product = screen.getByRole('combobox', { name: 'Product or service, line 1' });
    await user.click(product);
    await user.type(product, 'Kayak');
    await user.click(await screen.findByRole('option', { name: /Kayak tour/ }));
    await user.selectOptions(screen.getByLabelText('Payment method'), 'cash');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(source.createSalesReceipt).toHaveBeenCalledTimes(1));
    const [input, key] = source.createSalesReceipt.mock.calls[0]!;
    expect(key).toBe('key-1');
    expect(input).toMatchObject({ customerId: 'c1', depositAccountId: 'uf', paymentMethod: 'cash' });
    expect(input.lines).toHaveLength(1);
    expect(await screen.findByText(/payment method wasn’t stored/)).toBeInTheDocument();
  });

  it('opens a saved refund receipt with amounts read-only and voids it from More', async () => {
    source.refundReceipt.mockResolvedValue(saved);
    source.voidRefundReceipt.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRoute(() => <RefundReceiptViewPage />, {
      routePath: '/refund-receipts/$id',
      url: '/refund-receipts/4',
    });
    expect(
      await screen.findByText('To change amounts, void this refund receipt and enter a new one.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Product or service, line 1' })).toBeNull();
    expect(screen.getByLabelText('Check no.')).toHaveValue('1001');
    await user.click(screen.getByRole('button', { name: /More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Void' }));
    await user.type(screen.getByLabelText('Reason (optional)'), 'Entered twice');
    await user.click(screen.getByRole('button', { name: 'Void refund receipt' }));
    await waitFor(() => expect(source.voidRefundReceipt).toHaveBeenCalledWith('4', 'Entered twice'));
  });

  describe('multi-currency (M8-FX slice 3)', () => {
    beforeEach(() => {
      cust.currency = 'EUR';
      vi.spyOn(mockSource, 'fxSettings').mockResolvedValue({
        enabled: true,
        baseCurrency: 'USD',
        inUse: true,
      });
      vi.spyOn(mockSource, 'exchangeRates').mockResolvedValue([
        { id: 'r1', currencyCode: 'EUR', date: '2026-01-01', rate: '1.1', source: 'manual' },
      ]);
    });
    afterEach(() => {
      cust.currency = undefined;
      vi.restoreAllMocks();
    });

    const addKayakLine = async (user: ReturnType<typeof userEvent.setup>) => {
      const product = screen.getByRole('combobox', { name: 'Product or service, line 1' });
      await user.click(product);
      await user.type(product, 'Kayak');
      await user.click(await screen.findByRole('option', { name: /Kayak tour/ }));
    };

    it('Save and new forgets a rate typed on the last sales receipt for the same customer', async () => {
      source.createSalesReceipt.mockResolvedValue({
        receipt: { ...saved, number: 'REC-00007' },
        paymentDetailsSaved: true,
      });
      const user = userEvent.setup();
      renderRoute(() => <SalesReceiptNewPage />, {
        routePath: '/sales-receipts/new',
        url: '/sales-receipts/new?customerId=c1',
      });
      const rate = await screen.findByLabelText('Exchange rate', { exact: true });
      await waitFor(() => expect(rate).toHaveValue('1.1'));
      await user.clear(rate);
      await user.type(rate, '1.25');
      await addKayakLine(user);
      await user.click(screen.getByRole('button', { name: /Save and new/ }));
      await waitFor(() => expect(source.createSalesReceipt).toHaveBeenCalledTimes(1));
      expect(source.createSalesReceipt.mock.calls[0]![0]).toMatchObject({
        customerId: 'c1',
        exchangeRate: '1.25',
      });
      // The blank form (same customer) takes the stored rate again, not the one typed last time.
      await waitFor(() => expect(screen.getByLabelText('Exchange rate', { exact: true })).toHaveValue('1.1'));
    });

    it('refuses a refund receipt for a foreign customer: refund receipts are home-currency only', async () => {
      const user = userEvent.setup();
      renderRoute(() => <RefundReceiptNewPage />, {
        routePath: '/refund-receipts/new',
        url: '/refund-receipts/new?customerId=c1',
      });
      expect(
        await screen.findByText(/^Refund receipts are home-currency only for now\./),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Exchange rate', { exact: true })).toBeNull();
      await user.selectOptions(screen.getByLabelText('Refund from'), 'chk');
      await addKayakLine(user);
      await user.click(screen.getByRole('button', { name: 'Save and close' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Refund receipts are home-currency only for now.',
      );
      expect(source.createRefundReceipt).not.toHaveBeenCalled();
    });

    it('refuses a refund receipt for a foreign customer while the currency settings are loading', async () => {
      vi.spyOn(mockSource, 'fxSettings').mockReturnValue(new Promise(() => {}));
      const user = userEvent.setup();
      renderRoute(() => <RefundReceiptNewPage />, {
        routePath: '/refund-receipts/new',
        url: '/refund-receipts/new?customerId=c1',
      });
      expect(await screen.findByText(/^Checking the currency settings\./)).toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText('Refund from'), 'chk');
      await addKayakLine(user);
      await user.click(screen.getByRole('button', { name: 'Save and close' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Checking the currency settings.');
      expect(source.createRefundReceipt).not.toHaveBeenCalled();
    });

    it('refuses a refund receipt for a foreign customer when the currency settings fail to load', async () => {
      vi.spyOn(mockSource, 'fxSettings').mockRejectedValue(new Error('settings down'));
      const user = userEvent.setup();
      renderRoute(() => <RefundReceiptNewPage />, {
        routePath: '/refund-receipts/new',
        url: '/refund-receipts/new?customerId=c1',
      });
      expect(await screen.findByText(/^The currency settings couldn’t be loaded/)).toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText('Refund from'), 'chk');
      await addKayakLine(user);
      await user.click(screen.getByRole('button', { name: 'Save and close' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('The currency settings couldn’t be loaded');
      expect(source.createRefundReceipt).not.toHaveBeenCalled();
    });

    it('still saves a refund receipt for a home-currency customer when the currency settings fail to load', async () => {
      cust.currency = 'USD';
      vi.spyOn(mockSource, 'fxSettings').mockRejectedValue(new Error('settings down'));
      source.createRefundReceipt.mockResolvedValue({ ...saved, number: 'CN-5' });
      const user = userEvent.setup();
      renderRoute(() => <RefundReceiptNewPage />, {
        routePath: '/refund-receipts/new',
        url: '/refund-receipts/new?customerId=c1',
      });
      await screen.findByLabelText('Refund from');
      await user.selectOptions(screen.getByLabelText('Refund from'), 'chk');
      await addKayakLine(user);
      await user.click(screen.getByRole('button', { name: 'Save and close' }));
      await waitFor(() => expect(source.createRefundReceipt).toHaveBeenCalledTimes(1));
      expect(screen.queryByText(/currency settings/)).toBeNull();
    });
  });
});
