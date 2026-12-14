import { toMilli } from './money';
import {
  OpenDocument,
  agingBucket,
  buildOpenDocuments,
  daysPastDue,
} from './openDocuments';

const doc = (
  id: number,
  contactId: number,
  contactName: string,
  dueDate: string,
  amount: string,
  open: string,
): OpenDocument => ({
  id,
  referenceType: 'SaleInvoice',
  date: '2026-10-01',
  dueDate,
  number: `INV-${id}`,
  contactId,
  contactName,
  amount: toMilli(amount),
  open: toMilli(open),
});

const DOCS = [
  doc(1, 10, 'Smith Wedding', '2026-12-13', '1800.00', '800.00'),
  doc(2, 10, 'Smith Wedding', '2026-11-01', '135.30', '135.30'),
  doc(3, 11, 'Bay Gala', '2026-08-01', '50.00', '50.00'),
  doc(4, 11, 'Bay Gala', '2026-12-01', '99.00', '0.00'),
];

describe('C3 open documents (A/R aging detail, open invoices, collections)', () => {
  it('computes days past due and buckets like the aging summary', () => {
    expect(daysPastDue('2026-12-13', '2026-12-13')).toBe(0);
    expect(daysPastDue('2026-11-01', '2026-12-13')).toBe(42);
    expect(agingBucket(0).key).toBe('current');
    expect(agingBucket(30).key).toBe('d1_30');
    expect(agingBucket(31).key).toBe('d31_60');
    expect(agingBucket(91).key).toBe('d91_over');
  });

  it('groups by customer, skips paid documents and totals the open balance', () => {
    const res = buildOpenDocuments(DOCS, {
      asDate: '2026-12-13',
      groupBy: 'contact',
    });
    expect(res.rows.map((r) => r.id)).toEqual([
      'contact_11',
      'contact_10',
      'grand_total',
    ]);
    expect(res.rows[2].cells.open_balance).toBe(985.3);
    expect(res.totalOpen).toBe(985300n);
    const smith = res.rows[1].children!;
    expect(smith.map((r) => r.id)).toEqual([
      'SaleInvoice_2',
      'SaleInvoice_1',
      'contact_10_total',
    ]);
    expect(smith[0].cells).toMatchObject({
      past_due: 42,
      open_balance: 135.3,
      transaction_type: 'Invoice',
    });
    expect(smith[0].link).toEqual({
      referenceType: 'SaleInvoice',
      referenceId: 2,
    });
  });

  it('groups by aging bucket in bucket order', () => {
    const res = buildOpenDocuments(DOCS, {
      asDate: '2026-12-13',
      groupBy: 'aging',
    });
    expect(res.rows.map((r) => r.id)).toEqual([
      'current',
      'd31_60',
      'd91_over',
      'grand_total',
    ]);
  });

  it('collections: overdue only, with phone', () => {
    const res = buildOpenDocuments(
      DOCS.map((d) => ({ ...d, phone: '555-0100' })),
      {
        asDate: '2026-12-13',
        groupBy: 'contact',
        overdueOnly: true,
        withPhone: true,
      },
    );
    expect(res.totalOpen).toBe(185300n);
    expect(res.columns.map((c) => c.key)).toContain('phone');
  });
});
