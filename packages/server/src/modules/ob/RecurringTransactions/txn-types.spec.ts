import {
  assertJournalBalanced,
  buildOccurrencePayload,
  fromMilli,
  generatedNumber,
  mulMilli,
  normaliseTemplatePayload,
  payloadContactId,
  payloadTotalMilli,
  percentOfMilli,
  toMilli,
  txnSpec,
} from './txn-types';

describe('B4 transaction types', () => {
  describe('money in thousandths', () => {
    it('parses decimal strings and numbers without float error', () => {
      expect(toMilli('1234.56')).toBe(1234560n);
      expect(toMilli(0.1 + 0.2)).toBe(300n);
      expect(toMilli('-5.0005')).toBe(-5001n);
      expect(toMilli(null)).toBe(0n);
      expect(toMilli('abc')).toBe(0n);
    });

    it('multiplies with half-away-from-zero rounding', () => {
      expect(mulMilli(toMilli('3'), toMilli('33.333'))).toBe(99999n);
      expect(mulMilli(toMilli('1.5'), toMilli('0.001'))).toBe(2n);
    });

    it('formats to the cent when exact', () => {
      expect(fromMilli(1500000n)).toBe('1500.00');
      expect(fromMilli(250750n)).toBe('250.75');
      expect(fromMilli(1n)).toBe('0.001');
      expect(fromMilli(-1230n)).toBe('-1.23');
    });
  });

  describe('payloadTotalMilli', () => {
    it('sums item lines less line and document discounts plus adjustment', () => {
      const total = payloadTotalMilli('invoice', {
        entries: [
          { quantity: 2, rate: '100.10' },
          { quantity: 1, rate: 50, discount: 10, discountType: 'percentage' },
          { quantity: 1, rate: 20, discount: 5, discountType: 'amount' },
        ],
        discount: 10,
        discountType: 'amount',
        adjustment: '0.05',
      });
      // 200.20 + 45 + 15 - 10 + 0.05
      expect(fromMilli(total)).toBe('250.25');
    });

    it('rounds percentage discounts half away from zero, like mulMilli, instead of truncating', () => {
      // 12.5% of 1.230 = 0.15375: rounds to 0.154 (truncating gave 0.153).
      expect(percentOfMilli(1230n, 12500n)).toBe(154n);
      expect(percentOfMilli(-1230n, 12500n)).toBe(-154n);
      expect(
        payloadTotalMilli('invoice', {
          entries: [
            {
              quantity: 1,
              rate: '1.23',
              discount: 12.5,
              discountType: 'percentage',
            },
          ],
        }),
      ).toBe(1076n);
      expect(
        payloadTotalMilli('invoice', {
          entries: [{ quantity: 1, rate: '1.23' }],
          discount: 12.5,
          discountType: 'percentage',
        }),
      ).toBe(1076n);
    });

    it('uses debits for journals, categories for expenses, amount for transfers', () => {
      expect(
        payloadTotalMilli('journal_entry', {
          entries: [{ debit: '250.75' }, { credit: '250.75' }],
        }),
      ).toBe(250750n);
      expect(
        payloadTotalMilli('expense', {
          categories: [{ amount: '10.10' }, { amount: 20.2 }],
        }),
      ).toBe(30300n);
      expect(payloadTotalMilli('transfer', { amount: '400' })).toBe(400000n);
    });
  });

  it('refuses an unbalanced or empty journal template', () => {
    expect(() =>
      assertJournalBalanced({ entries: [{ debit: 10 }, { credit: 9.99 }] }),
    ).toThrow(
      expect.objectContaining({ errorType: 'RECURRING_JOURNAL_UNBALANCED' }),
    );
    expect(() => assertJournalBalanced({ entries: [] })).toThrow();
    expect(() =>
      assertJournalBalanced({
        entries: [{ debit: '0.1' }, { debit: '0.2' }, { credit: '0.3' }],
      }),
    ).not.toThrow();
  });

  it('reads the contact for the list', () => {
    expect(payloadContactId('invoice', { customerId: 7 })).toBe(7);
    expect(payloadContactId('bill', { vendorId: '9' })).toBe(9);
    expect(payloadContactId('expense', { payeeId: null })).toBeNull();
    expect(payloadContactId('journal_entry', { customerId: 7 })).toBeNull();
  });

  it('rejects types that cannot recur', () => {
    expect(() => txnSpec('payment')).toThrow(
      expect.objectContaining({ errorType: 'RECURRING_TXN_TYPE_INVALID' }),
    );
  });

  describe('buildOccurrencePayload', () => {
    it('dates the occurrence and keeps the due-date offset', () => {
      const out = buildOccurrencePayload(
        'bill',
        {
          billDate: '2026-12-01',
          dueDate: '2026-12-31',
          billNumber: 'X',
          vendorId: 1,
        },
        '2027-02-01',
        'RT5-20270201',
      );
      expect(out).toMatchObject({
        billDate: '2027-02-01',
        dueDate: '2027-03-03',
        billNumber: 'RT5-20270201',
        open: true,
      });
    });

    it('drops the number when the engine auto-numbers, and posts the invoice', () => {
      const out = buildOccurrencePayload(
        'invoice',
        { invoiceDate: '2026-12-01', invoiceNo: 'INV-9', delivered: false },
        '2027-01-01',
      );
      expect(out.invoiceNo).toBeUndefined();
      expect(out.delivered).toBe(true);
      expect(out.invoiceDate).toBe('2027-01-01');
    });

    it('forces the transfer type and never mutates the template', () => {
      const payload = {
        date: '2026-12-01',
        amount: 400,
        transactionType: 'other_income',
      };
      const out = buildOccurrencePayload('transfer', payload, '2026-12-08');
      expect(out.transactionType).toBe('transfer_to_account');
      expect(payload.transactionType).toBe('other_income');
      expect(payload.date).toBe('2026-12-01');
    });
  });

  it('normalises the stored payload', () => {
    expect(
      normaliseTemplatePayload(
        'journal_entry',
        { journalNumber: 'J1', entries: [] },
        '2026-12-13',
      ),
    ).toStrictEqual({ date: '2026-12-13', entries: [] });
  });

  it('builds generated numbers', () => {
    expect(generatedNumber(12, '2027-01-31')).toBe('RT12-20270131');
    expect(generatedNumber(12, '2027-01-31', 'a1b2')).toBe(
      'RT12-20270131-a1b2',
    );
  });
});
