import { describe, expect, it } from 'vitest';
import type { EstimateDetail } from '@/data/sales-docs';
import { defaultInvoice } from '@/features/invoices/invoice-schema';
import {
  defaultEstimate,
  estimateResolver,
  fromEstimateDetail,
  invoiceFromEstimate,
  toEstimateInput,
} from './estimate-schema';

const detail: EstimateDetail = {
  id: '7',
  estimateNo: 'E-7',
  customerId: '3',
  estimateDate: '2026-12-01',
  expirationDate: '2026-12-31',
  reference: '',
  message: 'Thanks for asking',
  memo: 'call first',
  discount: { kind: 'value', value: 15 },
  lines: [{ productId: '9', description: 'Work', qty: 10, rate: 100, taxRateId: null, amount: 100_000 }],
  subtotal: 100_000,
  total: 98_500,
};

describe('estimate schema', () => {
  it('starts with a 30-day expiration and no terms', () => {
    const v = defaultEstimate(new Date(2026, 11, 13));
    expect(v.invoiceDate).toBe('2026-12-13');
    expect(v.dueDate).toBe('2027-01-12');
    expect(v.termId).toBe('');
  });

  it('round-trips a saved estimate into an input', () => {
    const v = fromEstimateDetail(detail);
    expect(toEstimateInput(v, ' call first ')).toEqual({
      customerId: '3',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      estimateNo: 'E-7',
      message: 'Thanks for asking',
      memo: 'call first',
      discount: { kind: 'value', value: 15 },
      lines: [{ productId: '9', description: 'Work', qty: 10, rate: 100, taxRateId: null }],
    });
  });

  it('prefills an invoice from an estimate, keeping the invoice dates and number', () => {
    const inv = defaultInvoice('', new Date(2026, 11, 13), null);
    const v = invoiceFromEstimate(detail, inv);
    expect(v.customerId).toBe('3');
    expect(v.invoiceDate).toBe('2026-12-13');
    expect(v.lines.filter((l) => l.productId).length).toBe(1);
    expect(v.discountValue).toBe('15');
  });

  it('rewords date errors for estimates', async () => {
    const v = { ...fromEstimateDetail(detail), dueDate: '2026-11-01' };
    const r = await estimateResolver(v, undefined, { fields: {}, shouldUseNativeValidation: false });
    expect(r.errors.dueDate?.message).toBe('Expiration date is before the estimate date');
  });
});
