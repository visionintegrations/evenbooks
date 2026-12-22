import { sumBy } from 'lodash';
import { InvoiceAccrualGL } from './InvoiceAccrualGL';

const line = (totalExcludingTax: number, taxAmount: number) => ({
  totalExcludingTax,
  taxAmount,
  taxRateId: taxAmount ? 5 : null,
  sellAccountId: 500,
});

const buildEntries = (lines: ReturnType<typeof line>[], totalLocal: number) => {
  const gl = new InvoiceAccrualGL({
    id: 1,
    invoiceDate: '2023-01-01',
    exchangeRate: 2,
    totalLocal,
    discountAmountLocal: 0,
    adjustmentLocal: 0,
    entries: lines,
  } as any);
  gl.setARAccountId(1);
  gl.setTaxPayableAccountId(2);
  gl.setDiscountAccountId(3);
  gl.setOtherChargesAccountId(4);
  return gl.getInvoiceLedger().getEntries();
};

describe('InvoiceAccrualGL tax entries', () => {
  it('debits the tax of a negative line and credits the tax of the others', () => {
    // (1000 + 100) - (200 + 20) + 50 = 930 USD at a rate of 2.
    const entries = buildEntries(
      [line(1000, 100), line(-200, -20), line(50, 0)],
      1860,
    );
    const taxes = entries.filter((entry) => entry.accountId === 2);

    expect(taxes.map(({ debit, credit }) => [debit, credit])).toEqual([
      [0, 200],
      [40, 0],
    ]);
    expect(taxes.map((entry) => entry.taxRateId)).toEqual([5, 5]);
    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });
});
