import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { applyBody, depositBody, mapDeposit, refundBody } from './deposits';

const raw = {
  id: 7,
  customer_id: 5,
  customer_name: 'Lakeside Studio',
  deposit_date: '2026-12-01',
  reference_no: 'RET-1',
  payment_method: null,
  memo: null,
  deposit_account_id: 10,
  liability_account_id: 20,
  amount: 1000,
  applied: 600.125,
  refunded: 0,
  remaining: 399.875,
  status: 'partially_applied',
  allocations: [
    {
      id: 3,
      type: 'invoice',
      invoice_id: 99,
      account_id: null,
      date: '2026-12-05',
      amount: 600.125,
      voided_at: null,
    },
    {
      id: 4,
      type: 'refund',
      invoice_id: null,
      account_id: 40,
      date: '2026-12-06',
      amount: 50,
      voided_at: '2026-12-07',
    },
  ],
};

describe('engine customer deposits (B1)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('maps snake_case deposits to cents with string ids', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/customer-deposits' ? { body: { deposits: [raw] } } : undefined,
    );
    const [d] = await engineSource.customerDeposits({ customerId: '5', onlyOpen: true });
    expect(calls[0]!.search).toContain('customer_id=5');
    expect(calls[0]!.search).toContain('only_open=true');
    expect(d).toMatchObject({
      id: '7',
      customerId: '5',
      customerName: 'Lakeside Studio',
      referenceNo: 'RET-1',
      paymentMethod: '',
      amount: 100_000,
      applied: 60_013,
      remaining: 39_988,
      status: 'partially_applied',
    });
    expect(d!.allocations).toEqual([
      expect.objectContaining({ id: '3', type: 'invoice', invoiceId: '99', amount: 60_013, voided: false }),
      expect.objectContaining({ id: '4', type: 'refund', accountId: '40', voided: true }),
    ]);
  });

  it('builds request bodies in decimal currency units, omitting blanks', () => {
    expect(
      depositBody({
        customerId: '5',
        depositDate: '2026-12-01',
        amount: 100_050,
        depositAccountId: '10',
        liabilityAccountId: null,
        referenceNo: '',
        paymentMethod: 'Check',
        memo: '',
      }),
    ).toEqual({
      customerId: 5,
      depositDate: '2026-12-01',
      amount: 1000.5,
      depositAccountId: 10,
      referenceNo: undefined,
      paymentMethod: 'Check',
      memo: undefined,
    });
    expect(
      applyBody({
        date: '2026-12-05',
        entries: [
          { invoiceId: '99', amount: 60_000 },
          { invoiceId: '98', amount: 0 },
        ],
      }),
    ).toEqual({ date: '2026-12-05', entries: [{ invoiceId: 99, amount: 600 }] });
    expect(
      refundBody({ date: '2026-12-06', accountId: '40', amount: 1_99, referenceNo: 'CHK-1', memo: '' }),
    ).toEqual({ date: '2026-12-06', accountId: 40, amount: 1.99, referenceNo: 'CHK-1', memo: undefined });
  });

  it('posts apply, refund and voids to the B1 paths', async () => {
    const calls = stubEngine(() => ({ body: raw }));
    await engineSource.applyCustomerDeposit('7', {
      date: '2026-12-05',
      entries: [{ invoiceId: '99', amount: 100 }],
    });
    await engineSource.refundCustomerDeposit('7', {
      date: '2026-12-06',
      accountId: '40',
      amount: 100,
      referenceNo: '',
      memo: '',
    });
    await engineSource.voidCustomerDeposit('7');
    await engineSource.voidDepositAllocation('3');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/customer-deposits/7/apply',
      'POST /api/ob/customer-deposits/7/refund',
      'POST /api/ob/customer-deposits/7/void',
      'POST /api/ob/customer-deposit-allocations/3/void',
    ]);
  });

  it('reads the default liability account (null before first use)', async () => {
    stubEngine(() => ({ body: { liability_account: null } }));
    expect(await engineSource.customerDepositSettings()).toEqual({ liabilityAccountId: null });
    vi.unstubAllGlobals();
    stubEngine(() => ({ body: { liability_account: { id: 31, name: 'Customer Deposits' } } }));
    expect(await engineSource.customerDepositSettings()).toEqual({ liabilityAccountId: '31' });
  });

  it('mapDeposit defaults remaining to the amount', () => {
    expect(mapDeposit({ ...raw, remaining: undefined } as never).remaining).toBe(100_000);
  });
});
