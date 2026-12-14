import { describe, expect, it } from 'vitest';
import type { InvoiceSummary, InvoiceView } from '@/data/types';
import { invoiceStatus, viewedLabel } from './invoice-schema';

const inv = (over: Partial<InvoiceSummary> = {}): InvoiceSummary => ({
  id: '9',
  invoiceNo: '1009',
  customerId: '5',
  customerName: 'A Customer',
  invoiceDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: 20000,
  balance: 20000,
  paid: 0,
  delivered: true,
  ...over,
});

const view = (over: Partial<InvoiceView> = {}): InvoiceView => ({
  invoiceId: '9',
  firstViewedAt: '2026-12-10 08:15:00',
  lastViewedAt: '2026-12-14 17:40:12',
  viewCount: 3,
  ...over,
});

describe('viewedLabel (M7e V4)', () => {
  it('shows the last view on a sent, open invoice, with the first view and count in the tooltip', () => {
    const v = viewedLabel(inv(), view());
    expect(v).toEqual({
      line: 'Viewed 12/14/2026',
      title: 'First viewed 12/10/2026. Opened 3 times.',
      header: 'Viewed on 12/10/2026, last viewed 12/14/2026',
    });
  });

  it('uses singular wording and a short header when first and last view fall on the same day', () => {
    const v = viewedLabel(
      inv(),
      view({ firstViewedAt: '2026-12-14 08:00:00', lastViewedAt: '2026-12-14 09:00:00', viewCount: 1 }),
    );
    expect(v?.title).toBe('First viewed 12/14/2026. Opened once.');
    expect(v?.header).toBe('Viewed on 12/14/2026');
  });

  it('shows nothing when the invoice was never viewed', () => {
    expect(viewedLabel(inv(), undefined)).toBeNull();
    expect(viewedLabel(inv(), view({ viewCount: 0, firstViewedAt: null, lastViewedAt: null }))).toBeNull();
  });

  it('shows nothing on a draft (never sent)', () => {
    expect(viewedLabel(inv({ delivered: false }), view())).toBeNull();
  });

  it('shows nothing on a voided invoice (a void zeroes its amounts)', () => {
    expect(viewedLabel(inv({ total: 0, balance: 0 }), view())).toBeNull();
  });

  it('keeps the line on a paid invoice that was viewed, and never changes the status label', () => {
    const paid = inv({ balance: 0, paid: 20000 });
    expect(viewedLabel(paid, view())?.line).toBe('Viewed 12/14/2026');
    expect(invoiceStatus(paid, '2026-12-14').label).toBe('Paid');
    const overdue = inv({ dueDate: '2026-12-10' });
    expect(viewedLabel(overdue, view())).not.toBeNull();
    expect(invoiceStatus(overdue, '2026-12-14').label).toBe('Overdue 4 days');
  });
});
