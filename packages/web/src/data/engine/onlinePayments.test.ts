import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { centsToDecimal } from './onlinePayments';

const intent = {
  id: 12,
  status: 'succeeded',
  payment_received_id: 40,
  invoice_id: 9,
  customer_id: 5,
  received_amount: 200,
  refunded_amount: 50,
  refundable_amount: 150,
  refund_state: 'partial',
  fee_amount: null,
  fee_status: 'on_deposit',
  provider_enabled: true,
  needs_review: false,
  review_reason: null,
};
const refund = {
  id: 31,
  amount: 50,
  credit_part: 0,
  applied_part: 50,
  kind: 'document',
  status: 'succeeded',
  provider_status: 'pending',
  provider_refund_id: 'tr_1',
  review_reason: null,
  reason: 'Returned one item',
  source: 'app',
  refund_date: '2026-12-14',
  created_at: '2026-12-14 10:00:00',
};

describe('engine online payments (M7d)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('lists refundable intents in cents, keyed by the received payment', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/payments/intents' ? { body: { data: [intent] } } : undefined,
    );
    const [p] = await engineSource.onlinePayments();
    expect(calls[0]!.search).toBe('?refundable=true');
    expect(p).toEqual({
      id: '12',
      paymentReceivedId: '40',
      invoiceId: '9',
      customerId: '5',
      status: 'succeeded',
      received: 20000,
      refunded: 5000,
      refundable: 15000,
      refundState: 'partial',
      fee: null,
      feeStatus: 'on_deposit',
      providerEnabled: true,
      reviewReason: null,
    });
  });

  it('treats an engine without online payments as none', async () => {
    stubEngine(() => undefined);
    expect(await engineSource.onlinePayments()).toEqual([]);
  });

  it('posts the amount as a decimal string and maps the refund', async () => {
    const calls = stubEngine((req) =>
      req.method === 'POST' && new URL(req.url).pathname === '/api/ob/payments/intents/12/refund'
        ? { body: { data: intent, refund, delivery: { result: 'posted' } } }
        : undefined,
    );
    const r = await engineSource.refundOnlinePayment('12', { amount: 5000, reason: 'Returned one item' });
    expect(calls[0]!.body).toEqual({ amount: '50.00', reason: 'Returned one item' });
    expect(r.payment.refundable).toBe(15000);
    expect(r.refund).toMatchObject({
      id: '31',
      amount: 5000,
      kind: 'document',
      status: 'succeeded',
      source: 'app',
    });
  });

  it('leaves out an empty reason', async () => {
    const calls = stubEngine(() => ({ body: { data: intent, refund } }));
    await engineSource.refundOnlinePayment('12', { amount: 15000, reason: '' });
    expect(calls[0]!.body).toEqual({ amount: '150.00' });
  });

  it('maps a 409 error code for the dialog', async () => {
    stubEngine(() => ({
      status: 409,
      body: { errors: [{ type: 'PAYMENT_REFUND_EXCEEDS_BALANCE', message: 'x' }] },
    }));
    await expect(engineSource.refundOnlinePayment('12', { amount: 1, reason: '' })).rejects.toMatchObject({
      status: 409,
      codes: ['PAYMENT_REFUND_EXCEEDS_BALANCE'],
      fieldErrors: { amount: 'That is more than is left to refund on this payment.' },
    });
  });

  it('reads refund history and fees', async () => {
    stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/ob/payments/intents/12/refunds') return { body: { data: [refund] } };
      if (path === '/api/ob/payments/intents/12/fees')
        return { body: { data: [{ id: 3, amount: 3.2, fee_date: '2026-12-13', voided_at: null }] } };
      return undefined;
    });
    expect((await engineSource.onlineRefunds('12'))[0]).toMatchObject({
      amount: 5000,
      refundDate: '2026-12-14',
    });
    expect(await engineSource.onlineFees('12')).toEqual([
      { id: '3', amount: 320, feeDate: '2026-12-13', voided: false },
    ]);
  });

  it('formats cents as the engine decimal', () => {
    expect(centsToDecimal(5)).toBe('0.05');
    expect(centsToDecimal(15000)).toBe('150.00');
    expect(centsToDecimal(123456)).toBe('1234.56');
  });
});
