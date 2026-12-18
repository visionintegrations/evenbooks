import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FxPaymentPreview, FxPaymentPreviewRequest } from '@/data/types';
import { GainLossHint, usePaymentFxPreview } from '@/components/ForeignCurrencyFields';
import { parseApiError, payloadMessage } from '@/lib/api/errors';
import { gainLossText } from '@/lib/fx';
import { transferCurrency } from '@/features/money/transfer-logic';
import { previewRequests } from '@/features/bills/PayBillsPage';

const previews: FxPaymentPreviewRequest[] = [];
let answer: FxPaymentPreview = {
  exchangeRate: '1.2',
  currency: 'EUR',
  gainLoss: { amount: 500, currency: 'USD' },
};
let fail = false;
vi.mock('@/data/source', () => ({
  ds: () => ({
    paymentFxPreview: async (req: FxPaymentPreviewRequest) => {
      previews.push(req);
      if (fail) throw new Error('down');
      return answer;
    },
  }),
}));

const req = (amount: number): FxPaymentPreviewRequest => ({
  kind: 'receive',
  input: {
    customerId: '7',
    paymentDate: '2026-12-10',
    amount,
    referenceNo: '',
    depositAccountId: '3',
    memo: '',
    entries: [{ invoiceId: '41', amount }],
    exchangeRate: '1.2',
  },
  paymentId: '4',
});

function Harness({ r }: { r: FxPaymentPreviewRequest | null }) {
  const { preview, pending } = usePaymentFxPreview(r);
  return (
    <div>
      {preview ? <GainLossHint gainLoss={preview.gainLoss} /> : null}
      {pending ? <p>pending</p> : null}
    </div>
  );
}
const wrap = (r: FxPaymentPreviewRequest | null, client: QueryClient) => (
  <QueryClientProvider client={client}>
    <Harness r={r} />
  </QueryClientProvider>
);

describe('payment gain/loss preview hint', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    previews.length = 0;
    fail = false;
    answer = { exchangeRate: '1.2', currency: 'EUR', gainLoss: { amount: 500, currency: 'USD' } };
  });

  it('asks once after the typing stops and shows the engine’s gain', async () => {
    const client = new QueryClient();
    const { rerender } = render(wrap(req(1000), client));
    rerender(wrap(req(2000), client));
    rerender(wrap(req(3000), client));
    expect(previews).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(await screen.findByTestId('gain-loss-preview')).toHaveTextContent(
      'Exchange gain on this payment: $5.00',
    );
    expect(previews).toHaveLength(1);
    expect(previews[0]).toMatchObject({ paymentId: '4', input: { amount: 3000 } });
  });

  it('shows a loss as a positive amount with the word loss', async () => {
    answer = { exchangeRate: '1.2', currency: 'EUR', gainLoss: { amount: -125, currency: 'USD' } };
    render(wrap(req(1000), new QueryClient()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(await screen.findByTestId('gain-loss-preview')).toHaveTextContent(
      'Exchange loss on this payment: $1.25',
    );
  });

  it('a home payment (no request) asks nothing and shows nothing', async () => {
    render(wrap(null, new QueryClient()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(previews).toHaveLength(0);
    expect(screen.queryByTestId('gain-loss-preview')).toBeNull();
    expect(screen.queryByText('pending')).toBeNull();
  });

  it('a failed preview shows nothing (Save is never blocked by it)', async () => {
    fail = true;
    render(wrap(req(1000), new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(previews).toHaveLength(1);
    expect(screen.queryByTestId('gain-loss-preview')).toBeNull();
  });
});

describe('gain/loss text', () => {
  it('says gain, loss or none; saved payments say what they posted', () => {
    expect(gainLossText({ amount: 200, currency: 'USD' })).toBe('Exchange gain on this payment: $2.00');
    expect(gainLossText({ amount: -200, currency: 'USD' }, true)).toBe('Realized exchange loss: $2.00');
    expect(gainLossText(null)).toBe('No exchange gain or loss on this payment.');
    expect(gainLossText(null, true)).toBe('No exchange gain or loss posted.');
  });
});

describe('fx-3b error messages', () => {
  const err = (type: string, payload?: unknown) => parseApiError(400, { errors: [{ type, payload }] });

  it('CURRENCY_MISMATCH names the account currency and the allowed ones', () => {
    expect(
      err('CURRENCY_MISMATCH', {
        field: 'deposit_account_id',
        account_id: 3,
        currency_code: 'GBP',
        allowed: ['USD', 'EUR'],
      }).message,
    ).toBe('That account is in GBP. Choose an account in USD or EUR.');
    expect(
      err('CURRENCY_MISMATCH', { field: 'entries', document_id: 8, currency_code: 'GBP', allowed: ['EUR'] })
        .message,
    ).toBe('This includes a GBP document; only EUR ones can go on this transaction.');
    expect(err('CURRENCY_MISMATCH', { field: 'items', currencyCode: 'USD', allowed: ['EUR'] }).message).toBe(
      'This includes a USD payment; only EUR ones can go on this transaction.',
    );
  });

  it('CURRENCY_MISMATCH without a usable payload falls back to the general message', () => {
    expect(err('CURRENCY_MISMATCH').message).toMatch(/must share its currency/);
    expect(payloadMessage('CURRENCY_MISMATCH', { field: 'entries' })).toBeNull();
  });

  it('EXCHANGE_RATE_REQUIRED names the currency and date; the field is the rate', () => {
    const e = err('EXCHANGE_RATE_REQUIRED', { currency_code: 'EUR', date: '2026-12-10' });
    expect(e.message).toBe('There is no stored EUR rate on or before 2026-12-10. Enter the exchange rate.');
    expect(e.fieldErrors.exchangeRate).toBe(e.message);
  });

  it('INVALID_EXCHANGE_RATE, AMBIGUOUS_FIELD and FOREIGN_CURRENCY_NOT_SUPPORTED are in our words', () => {
    expect(err('INVALID_EXCHANGE_RATE').message).toMatch(/above 0 with no more than 9 decimal places/);
    expect(err('AMBIGUOUS_FIELD', { fields: ['exchangeRate', 'exchange_rate'] }).message).toMatch(
      /same field twice/,
    );
    expect(
      err('FOREIGN_CURRENCY_NOT_SUPPORTED', { currency_code: 'GBP', from_currency_code: 'EUR' }).message,
    ).toBe(
      'Money can’t move between two other currencies (EUR and GBP) yet. Use a home-currency account for one side.',
    );
    expect(err('FOREIGN_CURRENCY_NOT_SUPPORTED').message).toBe(
      'This kind of transaction can only use your home currency for now.',
    );
  });

  it('home-currency errors are untouched', () => {
    expect(payloadMessage('INVOICE_NUMBER_NOT_UNIQUE', { any: 1 })).toBeNull();
    expect(err('INVOICE_NUMBER_NOT_UNIQUE').message).toBe('This invoice number is already used.');
  });
});

describe('transfer currency', () => {
  it('home to home: no currency', () => {
    expect(transferCurrency({ currency: 'USD' }, { currency: null }, 'USD')).toEqual({
      currency: null,
      problem: null,
    });
  });
  it('one foreign side, or two in the same currency: that currency', () => {
    expect(transferCurrency({ currency: 'eur' }, { currency: 'USD' }, 'USD').currency).toBe('EUR');
    expect(transferCurrency({ currency: 'USD' }, { currency: 'EUR' }, 'USD').currency).toBe('EUR');
    expect(transferCurrency({ currency: 'EUR' }, { currency: 'EUR' }, 'USD').currency).toBe('EUR');
  });
  it('two different foreign currencies: refused on the form', () => {
    expect(transferCurrency({ currency: 'EUR' }, { currency: 'GBP' }, 'USD').problem).toMatch(/EUR and GBP/);
  });
  it('multi-currency off (no home given): never foreign', () => {
    expect(transferCurrency({ currency: 'EUR' }, undefined, '').currency).toBeNull();
  });
});

describe('pay bills previews', () => {
  const head = { paymentAccountId: '5', paymentDate: '2026-12-10' };
  it('one preview per foreign vendor, with the bill-payment body; home lines ask nothing', () => {
    const groups = previewRequests(
      [
        { billId: '1', vendorId: 'a', amount: 1000, exchangeRate: '1.1' },
        { billId: '2', vendorId: 'a', amount: 500, exchangeRate: '1.1' },
        { billId: '3', vendorId: 'b', amount: 700 },
      ],
      head,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.req).toEqual({
      kind: 'pay',
      input: {
        vendorId: 'a',
        paymentAccountId: '5',
        paymentDate: '2026-12-10',
        paymentNo: '',
        memo: '',
        entries: [
          { billId: '1', amount: 1000 },
          { billId: '2', amount: 500 },
        ],
        exchangeRate: '1.1',
      },
    });
  });
  it('skips vendors the screen can’t preview (credits applied) and an incomplete header', () => {
    const lines = [{ billId: '1', vendorId: 'a', amount: 1000, exchangeRate: '1.1' }];
    expect(previewRequests(lines, head, () => true)).toEqual([]);
    expect(previewRequests(lines, { ...head, paymentAccountId: '' })).toEqual([]);
  });
});
