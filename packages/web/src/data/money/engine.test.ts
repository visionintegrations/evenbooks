import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { bankDepositBody, cardCreditBody, engineMoney, transferBody } from './engine';

describe('engine money movement (M8 P2)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('maps undeposited items to cents with a type:id key', async () => {
    stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/undeposited-funds/items'
        ? {
            body: [
              {
                type: 'payment_received',
                id: 4,
                date: '2026-12-01',
                number: 'PAY-4',
                reference_no: null,
                customer_id: 9,
                customer_name: 'Lakeside Studio',
                currency_code: 'USD',
                amount: 425.5,
              },
            ],
          }
        : undefined,
    );
    expect(await engineMoney.undepositedItems()).toEqual([
      {
        type: 'payment_received',
        id: '4',
        key: 'payment_received:4',
        date: '2026-12-01',
        number: 'PAY-4',
        referenceNo: '',
        customerId: '9',
        customerName: 'Lakeside Studio',
        amount: 42_550,
      },
    ]);
  });

  it('posts a bank deposit in decimal units, leaving out blanks and a zero cash back', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/bank-deposits'
        ? {
            body: {
              id: 12,
              deposit_account_id: 3,
              deposit_date: '2026-12-14',
              total: 525.5,
              cash_back_amount: 0,
              status: 'posted',
              lines: [
                { id: 1, type: 'payment_received', source_id: 4, account_id: 7, amount: 425.5 },
                { id: 2, type: 'other', account_id: 50, received_from_id: 9, amount: 100 },
              ],
            },
          }
        : undefined,
    );
    const d = await engineMoney.saveBankDeposit({
      depositAccountId: '3',
      depositDate: '2026-12-14',
      referenceNo: '',
      memo: 'Friday',
      items: [{ type: 'payment_received', id: '4' }],
      lines: [
        {
          receivedFromId: '9',
          accountId: '50',
          description: '',
          paymentMethod: 'Check',
          referenceNo: '',
          amount: 10_000,
        },
      ],
      cashBackAccountId: null,
      cashBackAmount: 0,
      cashBackMemo: '',
    });
    expect(calls[0]!.body).toEqual({
      depositAccountId: 3,
      depositDate: '2026-12-14',
      memo: 'Friday',
      items: [{ type: 'payment_received', id: 4 }],
      lines: [{ accountId: 50, amount: 100, receivedFromId: 9, paymentMethod: 'Check' }],
    });
    expect(d).toMatchObject({ id: '12', total: 52_550, status: 'posted', cashBackAccountId: null });
    expect(d.lines[1]).toMatchObject({ type: 'other', receivedFromId: '9', amount: 10_000 });
  });

  it('sends cash back only with an account and a positive amount', () => {
    const base = {
      depositAccountId: '3',
      depositDate: '2026-12-14',
      referenceNo: 'D-1',
      memo: '',
      items: [],
      lines: [],
      cashBackMemo: 'Float',
    };
    expect(bankDepositBody({ ...base, cashBackAccountId: '60', cashBackAmount: 2_005 })).toMatchObject({
      referenceNo: 'D-1',
      cashBackAccountId: 60,
      cashBackAmount: 20.05,
      cashBackMemo: 'Float',
    });
    expect(bankDepositBody({ ...base, cashBackAccountId: '60', cashBackAmount: 0 })).not.toHaveProperty(
      'cashBackAccountId',
    );
  });

  it('voids a bank deposit and reads the voided status', async () => {
    const calls = stubEngine((req) =>
      req.method === 'POST' && new URL(req.url).pathname === '/api/ob/bank-deposits/12/void'
        ? {
            body: {
              id: 12,
              deposit_account_id: 3,
              deposit_date: '2026-12-14',
              total: 1,
              voided_at: '2026-12-14',
            },
          }
        : undefined,
    );
    expect((await engineMoney.voidBankDeposit('12')).status).toBe('voided');
    expect(calls[0]!.body).toEqual({});
  });

  it('builds transfer and pay-down bodies for ob/transfers', () => {
    expect(
      transferBody({
        kind: 'pay_down_credit_card',
        date: '2026-12-14',
        fromAccountId: '3',
        toAccountId: '21',
        amount: 30_000,
        memo: '',
      }),
    ).toEqual({
      kind: 'pay_down_credit_card',
      date: '2026-12-14',
      fromAccountId: 3,
      toAccountId: 21,
      amount: 300,
    });
  });

  it('posts a transfer, then reads it back with its void state', async () => {
    const calls = stubEngine((req) => {
      const p = `${req.method} ${new URL(req.url).pathname}`;
      if (p === 'POST /api/ob/transfers') return { body: { id: 33 } };
      if (p === 'GET /api/banking/transactions/33')
        return {
          body: {
            id: 33,
            date: '2026-12-14',
            amount: 500,
            description: 'To savings',
            cashflow_account_id: 3,
            credit_account_id: 4,
          },
        };
      if (p === 'GET /api/banking/transactions/33/void')
        return { status: 404, body: { errors: [{ type: 'DOCUMENT_NOT_VOIDED' }] } };
      return undefined;
    });
    const t = await engineMoney.saveTransfer({
      kind: 'transfer',
      date: '2026-12-14',
      fromAccountId: '3',
      toAccountId: '4',
      amount: 50_000,
      memo: 'To savings',
    });
    expect(calls[0]!.body).toEqual({
      kind: 'transfer',
      date: '2026-12-14',
      fromAccountId: 3,
      toAccountId: 4,
      amount: 500,
      memo: 'To savings',
    });
    expect(t).toEqual({
      id: '33',
      date: '2026-12-14',
      fromAccountId: '3',
      toAccountId: '4',
      amount: 50_000,
      memo: 'To savings',
      referenceNo: '',
      transactionNumber: '',
      status: 'posted',
    });
  });

  it('voids a transfer through the engine void route and reports it voided', async () => {
    const calls = stubEngine((req) => {
      const p = `${req.method} ${new URL(req.url).pathname}`;
      if (p === 'POST /api/banking/transactions/33/void') return { body: { message: 'ok' } };
      if (p === 'GET /api/banking/transactions/33')
        return {
          body: { id: 33, date: '2026-12-14', amount: 0, cashflow_account_id: 3, credit_account_id: 4 },
        };
      if (p === 'GET /api/banking/transactions/33/void') return { body: { data: { document_id: 33 } } };
      return undefined;
    });
    const t = await engineMoney.voidTransfer('33');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/banking/transactions/33/void' });
    expect(t).toMatchObject({ status: 'voided', amount: 0 });
  });

  it('passes other errors from the void lookup through', async () => {
    stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/api/banking/transactions/33')
        return {
          body: { id: 33, date: '2026-12-14', amount: 1, cashflow_account_id: 3, credit_account_id: 4 },
        };
      if (p === '/api/banking/transactions/33/void') return { status: 403, body: {} };
      return undefined;
    });
    await expect(engineMoney.transfer('33')).rejects.toBeInstanceOf(ApiError);
  });

  it('posts a credit card credit and maps its lines', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/credit-card-credits'
        ? {
            body: {
              id: 8,
              card_account_id: 21,
              payee_id: 5,
              credit_date: '2026-12-14',
              reference_no: 'RF-1',
              total: 80,
              status: 'posted',
              lines: [
                { id: 1, account_id: 60, description: 'Returned paper', amount: 50 },
                { id: 2, account_id: 61, description: null, amount: 30 },
              ],
            },
          }
        : undefined,
    );
    const c = await engineMoney.saveCardCredit({
      cardAccountId: '21',
      payeeId: '5',
      creditDate: '2026-12-14',
      referenceNo: 'RF-1',
      memo: '',
      lines: [
        { accountId: '60', description: 'Returned paper', amount: 5_000 },
        { accountId: '61', description: '', amount: 3_000 },
      ],
    });
    expect(calls[0]!.body).toEqual({
      cardAccountId: 21,
      payeeId: 5,
      creditDate: '2026-12-14',
      referenceNo: 'RF-1',
      lines: [
        { accountId: 60, amount: 50, description: 'Returned paper' },
        { accountId: 61, amount: 30 },
      ],
    });
    expect(c).toMatchObject({ id: '8', cardAccountId: '21', payeeId: '5', total: 8_000, status: 'posted' });
    expect(c.lines).toEqual([
      { id: '1', accountId: '60', description: 'Returned paper', amount: 5_000 },
      { id: '2', accountId: '61', description: '', amount: 3_000 },
    ]);
  });

  it('leaves out a blank payee on a card credit', () => {
    expect(
      cardCreditBody({
        cardAccountId: '21',
        payeeId: null,
        creditDate: '2026-12-14',
        referenceNo: '',
        memo: '',
        lines: [{ accountId: '60', description: '', amount: 1 }],
      }),
    ).toEqual({ cardAccountId: 21, creditDate: '2026-12-14', lines: [{ accountId: 60, amount: 0.01 }] });
  });

  it('maps engine error codes to form fields', async () => {
    stubEngine(() => ({
      status: 400,
      body: { errors: [{ type: 'TRANSFER_SAME_ACCOUNT', message: 'same', statusCode: 400 }] },
    }));
    const err = await engineMoney
      .saveTransfer({
        kind: 'transfer',
        date: '2026-12-14',
        fromAccountId: '3',
        toAccountId: '3',
        amount: 1,
        memo: '',
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).fieldErrors).toEqual({ toAccountId: 'The two accounts must be different.' });
  });
});
