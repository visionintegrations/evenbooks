import { toMilli } from '@/modules/ob/Reports/money';
import {
  LedgerGroup,
  buildAgingLedgerItems,
  groupItemsByContact,
} from './agingLedgerItems';

const row = (
  referenceType: string,
  referenceId: number,
  amount: number,
  date = '2026-01-10',
  contactId: number | null = 1,
): LedgerGroup => ({
  referenceType,
  referenceId,
  amount: toMilli(amount),
  date,
  contactId,
});

type Input = Parameters<typeof buildAgingLedgerItems>[0];

const build = (input: Partial<Input>) =>
  buildAgingLedgerItems({
    kind: 'invoice',
    asOf: '2026-03-31',
    ledger: [],
    scope: null,
    documents: [],
    links: [],
    owners: new Map(),
    ...input,
  });

const doc = (id: number, due: number, contactId = 1) => ({
  id,
  contactId,
  date: '2026-01-01',
  dueLocal: toMilli(due),
});
const link = (
  source: string,
  documentId: number,
  amount: number,
  rate = 1,
) => ({
  source,
  documentId,
  amount,
  rate,
});

describe('buildAgingLedgerItems', () => {
  it('leaves nothing for an open invoice and its part payment', () => {
    expect(
      build({
        ledger: [row('SaleInvoice', 1, 100), row('PaymentReceive', 1, -60)],
        documents: [doc(1, 40)],
        links: [link('PaymentReceive:1', 1, 60)],
      }),
    ).toEqual([]);
  });

  it('dates the unapplied part of a payment by the payment', () => {
    expect(
      build({
        ledger: [
          row('SaleInvoice', 1, 100),
          row('PaymentReceive', 1, -160, '2026-02-01'),
        ],
        links: [link('PaymentReceive:1', 1, 100)],
      }),
    ).toEqual([{ contactId: 1, date: '2026-02-01', amount: -60 }]);
  });

  it('ignores the links of a payment that has no ledger rows (voided or later)', () => {
    expect(
      build({
        ledger: [row('SaleInvoice', 1, 100)],
        documents: [doc(1, 100)],
        links: [link('PaymentReceive:1', 1, 100)],
      }),
    ).toEqual([]);
  });

  it('takes a refund off its credit note, and a write-off off its invoice', () => {
    expect(
      build({
        ledger: [
          row('CreditNote', 5, -90, '2026-02-01'),
          row('RefundCreditNote', 9, 50, '2026-03-01'),
          row('SaleInvoice', 1, 70),
          row('InvoiceWriteOff', 1, -70, '2026-03-01'),
        ],
        owners: new Map([
          ['RefundCreditNote:9', 'CreditNote:5'],
          ['InvoiceWriteOff:1', 'SaleInvoice:1'],
        ]),
      }),
    ).toEqual([{ contactId: 1, date: '2026-02-01', amount: -40 }]);
  });

  it('reopens an invoice by the applied part of an online refund', () => {
    expect(
      build({
        ledger: [
          row('SaleInvoice', 1, 100),
          row('PaymentReceive', 1, -100),
          row('ObPaymentRefund', 3, 30),
        ],
        documents: [doc(1, 30)],
        links: [
          link('PaymentReceive:1', 1, 100),
          link('PaymentReceive:1', 1, -30),
        ],
        owners: new Map([['ObPaymentRefund:3', 'PaymentReceive:1']]),
      }),
    ).toEqual([]);
  });

  it('keeps journal lines in full, each under its contact and date', () => {
    expect(
      build({
        ledger: [
          row('Journal', 1, -45, '2026-02-01', 1),
          row('Journal', 1, 20, '2026-02-01', 2),
          row('Journal', 1, 5, '2026-02-01', null),
        ],
      }),
    ).toEqual([
      { contactId: 1, date: '2026-02-01', amount: -45 },
      { contactId: 2, date: '2026-02-01', amount: 20 },
      { contactId: null, date: '2026-02-01', amount: 5 },
    ]);
  });

  it('puts an exchange gain or loss line without a contact on its bill payment', () => {
    // Bill 100 at 1.10; 40 paid at 1.20: 48 less the 4 loss is 44 at the bill's rate.
    expect(
      build({
        kind: 'bill',
        ledger: [
          row('BillPayment', 1, 4, '2026-02-01', null),
          row('BillPayment', 1, -48, '2026-02-01', 7),
          row('Bill', 1, 110, '2026-01-01', 7),
        ],
        documents: [doc(1, 66, 7)],
        links: [link('BillPayment:1', 1, 40, 1.1)],
      }),
    ).toEqual([]);
  });

  it('keeps exchange rounding, on the report date', () => {
    expect(
      build({
        ledger: [
          row('SaleInvoice', 1, 41.146),
          row('PaymentReceive', 1, -41.15),
        ],
        links: [link('PaymentReceive:1', 1, 33.33, 1.2345)],
      }),
    ).toEqual([{ contactId: 1, date: '2026-03-31', amount: -0.004 }]);
  });

  describe('revaluations', () => {
    const run = (id: number, contactId: number, amount: number) => [
      row('ObFxRevaluation', id, amount, '2026-01-31', contactId),
      row('ObFxRevaluationReversal', id, -amount, '2026-02-01', contactId),
    ];

    it('nets a run with its reversal, per contact', () => {
      expect(build({ ledger: [...run(1, 1, 50), ...run(1, 2, -20)] })).toEqual(
        [],
      );
    });

    it('shows a run that is not reversed yet, for its own contact only', () => {
      const [open] = run(2, 1, 30);
      expect(build({ ledger: [...run(1, 1, 50), open] })).toEqual([
        { contactId: 1, date: '2026-01-31', amount: 30 },
      ]);
      // A reversal of another contact in the same run does not net this one.
      expect(build({ ledger: [open, run(2, 2, 30)[1]] })).toHaveLength(2);
    });

    it('nets the rows inside the filter', () => {
      const rows = run(1, 1, 50);
      expect(
        build({ ledger: rows, scope: { rows, transactions: [] } }),
      ).toEqual([]);
    });
  });

  describe('exchange differences of fully settled documents', () => {
    // 100 at 1.10: a credit of 50 at 1.20 took off 60, so the final payment took off 50.
    const credit = (amount = 50) => ({
      ...link('CreditNote:5', 1, amount, 1.1),
      sourceRate: 1.2,
    });
    const payment = (sourceAmount = 50) => ({
      ...link('PaymentReceive:9', 1, 50, 1.1),
      sourceRate: 1.1,
      sourceAmount,
    });
    const ledger = [
      row('SaleInvoice', 1, 110, '2026-01-01'),
      row('CreditNote', 5, -60, '2026-01-10'),
      row('PaymentReceive', 9, -55, '2026-03-20'),
      row('PaymentReceive', 9, 5, '2026-03-20'),
    ];

    it('nets the settlements of an invoice', () => {
      expect(build({ ledger, links: [credit(), payment()] })).toEqual([]);
    });

    it('nets the settlements of a bill', () => {
      expect(
        build({
          kind: 'bill',
          ledger: [
            row('Bill', 1, 110, '2026-01-01'),
            row('VendorCredit', 5, -60, '2026-01-10'),
            row('BillPayment', 9, -55, '2026-03-20'),
            row('BillPayment', 9, 5, '2026-03-20', null),
          ],
          links: [
            { ...credit(), source: 'VendorCredit:5' },
            { ...payment(), source: 'BillPayment:9' },
          ],
        }),
      ).toEqual([]);
    });

    it('keeps what is still open on the credit and on the payment', () => {
      expect(
        build({
          ledger: [
            ledger[0],
            // 20 more on the credit (24 home), 30 more on the payment (33 home).
            row('CreditNote', 5, -84, '2026-01-10'),
            row('PaymentReceive', 9, -88, '2026-03-20'),
            ledger[3],
          ],
          links: [credit(), payment(80)],
        }),
      ).toEqual([
        { contactId: 1, date: '2026-01-10', amount: -24 },
        { contactId: 1, date: '2026-03-20', amount: -33 },
      ]);
    });

    it('dates a difference that nothing absorbed by the last settlement', () => {
      expect(
        build({
          ledger: [
            ledger[0],
            ledger[1],
            row('CreditNote', 6, -60, '2026-02-10'),
          ],
          links: [credit(), { ...credit(), source: 'CreditNote:6' }],
        }),
      ).toEqual([{ contactId: 1, date: '2026-02-10', amount: -10 }]);
    });

    it('leaves the difference on the credit while the invoice is open', () => {
      expect(
        build({
          ledger: ledger.slice(0, 2),
          documents: [doc(1, 55)],
          links: [credit(), payment()],
        }),
      ).toEqual([{ contactId: 1, date: '2026-01-10', amount: -5 }]);
    });
  });

  it('takes only the transactions in scope, net of settlements in other branches', () => {
    const credit = row('PaymentReceive', 2, -25);
    expect(
      build({
        ledger: [
          row('SaleInvoice', 1, 100),
          row('PaymentReceive', 1, -100),
          credit,
          row('Journal', 1, -5),
        ],
        // The payment of invoice 1 is in another branch.
        scope: {
          rows: [row('SaleInvoice', 1, 100), credit],
          transactions: [row('SaleInvoice', 1, 100), credit],
        },
        links: [link('PaymentReceive:1', 1, 100)],
      }),
    ).toEqual([{ contactId: 1, date: '2026-01-10', amount: -25 }]);
  });

  it('adds up to the ledger when the settlement tables miss an entry', () => {
    const items = build({
      ledger: [row('SaleInvoice', 1, 100), row('PaymentReceive', 1, -60)],
      documents: [doc(1, 40)],
    });
    expect(items.reduce((s, i) => s + i.amount, 0) + 40).toBe(100 - 60);
  });
});

describe('groupItemsByContact', () => {
  it('groups the items of unknown contacts under the unassigned contact', () => {
    const item = (contactId: number | null) => ({
      contactId,
      date: '2026-01-01',
      amount: 1,
    });
    expect(
      groupItemsByContact([item(1), item(null), item(8)], [{ id: 1 }]),
    ).toEqual({ 1: [item(1)], 0: [item(null), item(8)] });
  });
});
