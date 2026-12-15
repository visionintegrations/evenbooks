import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { bankDepositBody, transferBody } from '../money/engine';
import type { BankDepositInput, TransferInput } from '../money/types';
import type { BillPaymentInput, PaymentInput } from '../types';
import { billPaymentEditBody, mapBillPaymentDetail, mapPaymentDetail } from './find-fix';
import {
  fxOpenDocuments,
  fxPreviewBody,
  mapFxOpenDocument,
  previewPaymentFx,
  resolveExchangeRate,
} from './fx-payments';
import { paymentBody } from './invoices';
import { billPaymentBody, payBillsBody } from './purchases';

const payment: PaymentInput = {
  customerId: '7',
  paymentDate: '2026-12-10',
  amount: 10000,
  referenceNo: '',
  depositAccountId: '3',
  memo: '',
  entries: [{ invoiceId: '41', amount: 10000 }],
};
const billPayment: BillPaymentInput = {
  vendorId: '9',
  paymentAccountId: '5',
  paymentDate: '2026-12-10',
  paymentNo: '',
  memo: '',
  entries: [{ billId: '61', amount: 5000 }],
};
const transfer: TransferInput = {
  kind: 'transfer',
  date: '2026-12-10',
  fromAccountId: '1',
  toAccountId: '2',
  amount: 100000,
  memo: '',
};
const deposit: BankDepositInput = {
  depositAccountId: '2',
  depositDate: '2026-12-10',
  referenceNo: '',
  memo: '',
  items: [],
  lines: [
    {
      receivedFromId: null,
      accountId: '8',
      description: '',
      paymentMethod: '',
      referenceNo: '',
      amount: 2500,
    },
  ],
  cashBackAccountId: null,
  cashBackAmount: 0,
  cashBackMemo: '',
};

/** Every key anywhere in a body, nested objects and arrays included. */
const keysOf = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap(keysOf)
    : v && typeof v === 'object'
      ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)])
      : [];
const rateKeys = (body: unknown) => keysOf(body).filter((k) => /^exchange_?rate$/i.test(k));

describe('fx-3b request mappers: one spelling of the rate key', () => {
  const foreign: [string, unknown][] = [
    ['receive payment', paymentBody({ ...payment, exchangeRate: '1.1' })],
    [
      'bill payment (pay bills)',
      billPaymentBody(billPayment, '9', [{ billId: '61', amount: 5000, exchangeRate: '1.1' }]),
    ],
    [
      'pay bills',
      payBillsBody({
        paymentAccountId: '5',
        paymentDate: '2026-12-10',
        payments: [{ billId: '61', vendorId: '9', amount: 5000, exchangeRate: '1.1' }],
      }),
    ],
    ['bill payment edit', billPaymentEditBody({ ...billPayment, exchangeRate: '1.1' })],
    ['transfer', transferBody({ ...transfer, exchangeRate: '1.1' })],
    ['bank deposit', bankDepositBody({ ...deposit, exchangeRate: '1.1' })],
    [
      'receive preview',
      fxPreviewBody({ kind: 'receive', input: { ...payment, exchangeRate: '1.1' }, paymentId: '4' }),
    ],
    ['pay preview', fxPreviewBody({ kind: 'pay', input: { ...billPayment, exchangeRate: '1.1' } })],
  ];
  it.each(foreign)('%s sends exchangeRate once, never exchange_rate', (_name, body) => {
    expect(rateKeys(body)).toEqual(['exchangeRate']);
  });

  const home: [string, unknown][] = [
    ['receive payment', paymentBody(payment)],
    ['bill payment edit', billPaymentEditBody(billPayment)],
    ['transfer', transferBody(transfer)],
    ['bank deposit', bankDepositBody(deposit)],
    ['receive preview', fxPreviewBody({ kind: 'receive', input: payment })],
  ];
  it.each(home)('%s at home sends no rate key at all', (_name, body) => {
    expect(rateKeys(body)).toEqual([]);
  });

  it('sends every rate as the decimal string (transfers, deposits, payments and previews)', () => {
    expect(transferBody({ ...transfer, exchangeRate: '1.123456789' })).toMatchObject({
      exchangeRate: '1.123456789',
    });
    expect(bankDepositBody({ ...deposit, exchangeRate: '0.9' })).toMatchObject({ exchangeRate: '0.9' });
    expect(billPaymentEditBody({ ...billPayment, exchangeRate: '1.25' })).toMatchObject({
      exchangeRate: '1.25',
    });
    expect(paymentBody({ ...payment, exchangeRate: '1.123456789' })).toMatchObject({
      exchangeRate: '1.123456789',
    });
    expect(
      billPaymentBody(billPayment, '9', [{ billId: '61', amount: 5000, exchangeRate: '1.1' }]),
    ).toMatchObject({ exchangeRate: '1.1' });
    expect(
      fxPreviewBody({ kind: 'pay', input: { ...billPayment, exchangeRate: '0.987654321' }, paymentId: '3' }),
    ).toMatchObject({ exchangeRate: '0.987654321', paymentId: 3 });
    expect(fxPreviewBody({ kind: 'receive', input: { ...payment, exchangeRate: '1.25' } })).toMatchObject({
      exchangeRate: '1.25',
    });
    expect(transferBody(transfer)).not.toHaveProperty('homeAmount');
  });

  it('adds payment_id (camelCase) to an edit preview only', () => {
    expect(fxPreviewBody({ kind: 'pay', input: billPayment, paymentId: '12' })).toMatchObject({
      paymentId: 12,
    });
    expect(fxPreviewBody({ kind: 'pay', input: billPayment })).not.toHaveProperty('paymentId');
    expect(fxPreviewBody({ kind: 'receive', input: payment })).toEqual(paymentBody(payment));
  });
});

describe('fx-3b engine adapters', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves the default rate as canonical text; EXCHANGE_RATE_REQUIRED gives null', async () => {
    const calls = stubEngine((req) => {
      const url = new URL(req.url);
      if (url.searchParams.get('currency_code') === 'EUR')
        return {
          body: { currency_code: 'EUR', date: '2026-12-10', rate: '1.100000000', rate_date: '2026-12-01' },
        };
      return {
        status: 400,
        body: {
          errors: [{ type: 'EXCHANGE_RATE_REQUIRED', payload: { currency_code: 'GBP', date: '2026-12-10' } }],
        },
      };
    });
    expect(await resolveExchangeRate('eur', '2026-12-10')).toBe('1.1');
    expect(await resolveExchangeRate('GBP', '2026-12-10')).toBeNull();
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/ob/fx/rates/resolve' });
    expect(calls[0]!.search).toContain('currency_code=EUR');
    expect(calls[0]!.search).toContain('date=2026-12-10');
  });

  it('other resolve failures still throw', async () => {
    stubEngine(() => ({ status: 500, body: {} }));
    await expect(resolveExchangeRate('EUR', '2026-12-10')).rejects.toThrow();
  });

  it('maps open documents with their currency and home due amount', async () => {
    const calls = stubEngine(() => ({
      body: [
        {
          id: 41,
          number: 'INV-41',
          date: '2026-12-01',
          due_date: '2026-12-31',
          total: '200.00',
          due_amount: '150.00',
          currency_code: 'EUR',
          exchange_rate: '1.100000000',
          due_amount_home: '165.00',
        },
      ],
    }));
    const rows = await fxOpenDocuments('receive', { contactId: '7', currency: 'eur' });
    expect(rows).toEqual([
      {
        id: '41',
        number: 'INV-41',
        date: '2026-12-01',
        dueDate: '2026-12-31',
        total: 20000,
        due: 15000,
        currency: 'EUR',
        exchangeRate: '1.1',
        dueHome: 16500,
      },
    ]);
    expect(calls[0]!.path).toBe('/api/ob/fx/payments/received/open-invoices');
    expect(calls[0]!.search).toContain('customer_id=7');
    expect(calls[0]!.search).toContain('currency_code=EUR');
    await fxOpenDocuments('pay', {});
    expect(calls[1]!.path).toBe('/api/ob/fx/payments/paid/open-bills');
    expect(calls[1]!.search).toBe('');
  });

  it('a home row keeps rate 1 and its due amount as the home value', () => {
    expect(
      mapFxOpenDocument({
        id: 1,
        total: 10,
        dueAmount: 10,
        currencyCode: 'USD',
        exchangeRate: 1,
        dueAmountHome: '10.00',
      }),
    ).toMatchObject({ currency: 'USD', exchangeRate: '1', due: 1000, dueHome: 1000 });
  });

  it('previews a payment: gain is positive, null = none', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname.endsWith('/received/preview')
        ? {
            body: {
              exchange_rate: 1.15,
              currency_code: 'EUR',
              realized_gain_loss: { amount: '5.00', currency_code: 'USD' },
            },
          }
        : { body: { exchange_rate: 1, currency_code: 'USD', realized_gain_loss: null } },
    );
    const p = await previewPaymentFx({
      kind: 'receive',
      input: { ...payment, exchangeRate: '1.15' },
      paymentId: '4',
    });
    expect(p).toEqual({ exchangeRate: '1.15', currency: 'EUR', gainLoss: { amount: 500, currency: 'USD' } });
    expect(calls[0]!.body).toMatchObject({ exchangeRate: '1.15', paymentId: 4, customerId: 7 });
    const home = await previewPaymentFx({ kind: 'pay', input: billPayment });
    expect(home.gainLoss).toBeNull();
    expect(calls[1]!.path).toBe('/api/ob/fx/payments/paid/preview');
  });
});

describe('fx-3b saved payments', () => {
  it('reads the rate, currency and posted gain/loss of a received payment', () => {
    const d = mapPaymentDetail(
      {
        id: 4,
        customerId: 7,
        paymentDate: '2026-12-10',
        amount: 100,
        depositAccountId: 3,
        exchangeRate: '1.150000000',
        currencyCode: 'eur',
        realizedGainLoss: { amount: '-2.50', currencyCode: 'USD' },
      },
      [],
      false,
    );
    expect(d).toMatchObject({
      exchangeRate: '1.15',
      currency: 'EUR',
      gainLoss: { amount: -250, currency: 'USD' },
    });
  });

  it('a bill payment without the fx keys maps as before (no currency, no gain/loss key)', () => {
    const d = mapBillPaymentDetail(
      { id: 5, vendorId: 9, paymentDate: '2026-12-10', paymentAccountId: 5, amount: 50 },
      [],
      false,
    );
    expect(d).not.toHaveProperty('currency');
    expect(d).not.toHaveProperty('gainLoss');
    expect(d.exchangeRate).toBe('');
  });

  it('a bill payment with null realized_gain_loss has gainLoss null', () => {
    const d = mapBillPaymentDetail(
      {
        id: 5,
        vendorId: 9,
        paymentDate: '2026-12-10',
        paymentAccountId: 5,
        amount: 50,
        exchangeRate: 1.2,
        currencyCode: 'EUR',
        realizedGainLoss: null,
      },
      [],
      false,
    );
    expect(d).toMatchObject({ exchangeRate: '1.2', currency: 'EUR', gainLoss: null });
  });
});
