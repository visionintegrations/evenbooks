import { describe, expect, it } from 'vitest';
import type { OnlinePayment } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import {
  feeStatusLabel,
  onlineByPayment,
  PROVIDER_OFF_HINT,
  refundAction,
  refundAmountProblem,
  refundErrorIsStale,
  refundStatusLabel,
  refundToast,
} from './online-refund';

const pay = (over: Partial<OnlinePayment> = {}): OnlinePayment => ({
  id: '12',
  paymentReceivedId: '40',
  invoiceId: '9',
  customerId: '5',
  status: 'succeeded',
  received: 20000,
  refunded: 0,
  refundable: 20000,
  refundState: 'none',
  fee: null,
  feeStatus: null,
  providerEnabled: true,
  reviewReason: null,
  ...over,
});

describe('onlineByPayment', () => {
  it('keys online payments by received payment and skips unsettled ones', () => {
    const map = onlineByPayment([pay(), pay({ id: '13', paymentReceivedId: null })]);
    expect([...map.keys()]).toEqual(['40']);
    expect(onlineByPayment(undefined).size).toBe(0);
  });
});

describe('refundAction', () => {
  it('is hidden for non-online payments and roles that cannot refund', () => {
    expect(refundAction(undefined, true)).toEqual({ kind: 'hidden' });
    expect(refundAction(pay(), false)).toEqual({ kind: 'hidden' });
  });
  it('is hidden when nothing is left to refund', () => {
    expect(refundAction(pay({ refundable: 0, refunded: 20000 }), true)).toEqual({ kind: 'hidden' });
  });
  it('shows a disabled "Refund in progress" while a refund is in flight', () => {
    expect(refundAction(pay({ status: 'refunding' }), true)).toMatchObject({
      kind: 'disabled',
      label: 'Refund in progress',
    });
  });
  it('is disabled with a hint when the provider is not configured', () => {
    expect(refundAction(pay({ providerEnabled: false }), true)).toEqual({
      kind: 'disabled',
      label: 'Refund',
      hint: PROVIDER_OFF_HINT,
    });
  });
  it('is enabled otherwise', () => {
    expect(refundAction(pay({ refunded: 5000, refundable: 15000 }), true)).toEqual({ kind: 'enabled' });
  });
});

describe('refundAmountProblem', () => {
  it('needs 0 < amount <= refundable', () => {
    expect(refundAmountProblem(null, 15000)).toBe('Enter an amount more than zero.');
    expect(refundAmountProblem(0, 15000)).toBe('Enter an amount more than zero.');
    expect(refundAmountProblem(15001, 15000)).toBe('You can refund at most $150.00.');
    expect(refundAmountProblem(15000, 15000)).toBeNull();
    expect(refundAmountProblem(1, 15000)).toBeNull();
  });
});

describe('refundErrorIsStale', () => {
  it('is true for balance and in-flight conflicts only', () => {
    expect(refundErrorIsStale(new ApiError('x', 409, ['PAYMENT_REFUND_EXCEEDS_BALANCE']))).toBe(true);
    expect(refundErrorIsStale(new ApiError('x', 409, ['PAYMENT_REFUND_IN_PROGRESS']))).toBe(true);
    expect(refundErrorIsStale(new ApiError('x', 409, ['PAYMENT_ALREADY_REFUNDED']))).toBe(true);
    expect(refundErrorIsStale(new ApiError('x', 502, ['PAYMENT_REFUND_FAILED']))).toBe(false);
    expect(refundErrorIsStale(new Error('x'))).toBe(false);
  });
});

describe('refundToast', () => {
  const refund = {
    id: '31',
    amount: 5000,
    status: 'succeeded',
    kind: 'document',
    reason: null,
    reviewReason: null,
    source: 'app' as const,
    refundDate: null,
    createdAt: null,
  };
  it('confirms a settled refund', () => {
    expect(refundToast({ payment: pay(), refund }, 5000)).toBe('Refund of $50.00 sent');
  });
  it('says the books update later for a pending refund', () => {
    expect(
      refundToast({ payment: pay(), refund: { ...refund, status: 'pending', kind: null } }, 5000),
    ).toMatch(/^Refund of \$50\.00 sent\. Your books update/);
  });
  it('asks the user to record a refund of a deposited payment', () => {
    const msg =
      'Refund sent. This payment is in a bank deposit, so record the refund in your books yourself.';
    expect(refundToast({ payment: pay({ reviewReason: 'refund_deposited' }), refund }, 5000)).toBe(msg);
    expect(refundToast({ payment: pay(), refund: { ...refund, kind: 'none' } }, 5000)).toBe(msg);
  });
});

describe('labels', () => {
  it('describes refund and fee states', () => {
    expect(refundStatusLabel('succeeded', 'document')).toBe('Refunded');
    expect(refundStatusLabel('succeeded', 'none')).toBe('Refunded, not recorded');
    expect(refundStatusLabel('pending', null)).toBe('Waiting for provider');
    expect(feeStatusLabel('on_deposit')).toBe('Record it on the bank deposit');
    expect(feeStatusLabel(null)).toBe('Not known yet');
  });
});
