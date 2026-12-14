import { describe, expect, it } from 'vitest';
import { NEW_MENU, showPlannedFrom, visibleNewMenu } from './new-menu';

const labels = (cols: ReturnType<typeof visibleNewMenu>) => cols.map((c) => c.items.map((i) => i.label));

describe('+ New menu', () => {
  it('keeps the classic four columns in order', () => {
    expect(NEW_MENU.map((c) => c.heading)).toEqual(['Customers', 'Vendors', 'Employees', 'Other']);
  });

  it('compact view shows the spec 2.1 short list', () => {
    const v = labels(visibleNewMenu(NEW_MENU, { full: false, showPlanned: true, search: '' }));
    expect(v).toEqual([
      ['Invoice', 'Receive payment', 'Estimate', 'Sales receipt'],
      ['Expense', 'Check', 'Bill'],
      ['Single time activity'],
      ['Bank deposit', 'Transfer', 'Journal entry'],
    ]);
  });

  it('full view lists Customers items in spec order', () => {
    const v = labels(visibleNewMenu(NEW_MENU, { full: true, showPlanned: true, search: '' }));
    expect(v[0]).toEqual([
      'Invoice',
      'Receive payment',
      'Statement',
      'Estimate',
      'Credit memo',
      'Sales receipt',
      'Refund receipt',
      'Delayed credit',
      'Delayed charge',
      'Add customer',
    ]);
  });

  it('hides items the engine lacks when planned features are off (spec 2.3)', () => {
    const v = labels(visibleNewMenu(NEW_MENU, { full: true, showPlanned: false, search: '' }));
    expect(v[0]).not.toContain('Statement');
    expect(v[1]).not.toContain('Purchase order');
    expect(v[2]).toEqual(['Single time activity', 'Weekly timesheet']);
  });

  it('shows Purchase order once the engine has purchase orders (M7-3c)', () => {
    const v = labels(
      visibleNewMenu(NEW_MENU, {
        full: true,
        showPlanned: false,
        search: '',
        modules: { purchaseOrders: true },
      }),
    );
    expect(v[1]).toContain('Purchase order');
    expect(NEW_MENU[1]!.items.find((i) => i.label === 'Purchase order')!.to).toBe('/purchase-orders/new');
  });

  it('shows the M8 P2 money movement forms without planned features, on their own routes', () => {
    const v = visibleNewMenu(NEW_MENU, { full: true, showPlanned: false, search: '' });
    const items = v.flatMap((c) => c.items);
    const to = (label: string) => items.find((i) => i.label === label)?.to;
    expect(to('Bank deposit')).toBe('/bank-deposits/new');
    expect(to('Transfer')).toBe('/transfers/new');
    expect(to('Pay down credit card')).toBe('/pay-down-credit-card/new');
    expect(to('Credit card credit')).toBe('/credit-card-credits/new');
    expect(items.some((i) => i.to === '/new/transfer')).toBe(false);
  });

  it('search filters across all columns, ignoring compact mode', () => {
    const v = labels(visibleNewMenu(NEW_MENU, { full: false, showPlanned: true, search: 'credit' }));
    expect(v[0]).toEqual(['Credit memo', 'Delayed credit']);
    expect(v[1]).toEqual(['Vendor credit', 'Credit card credit']);
    expect(v[3]).toEqual(['Pay down credit card']);
  });
});

describe('showPlannedFrom (VITE_SHOW_PLANNED)', () => {
  it.each([undefined, '', 'false', 'TRUE', '1', 'yes'])('hides planned items for %j', (v) =>
    expect(showPlannedFrom(v)).toBe(false),
  );

  it('shows planned items only for the exact string "true"', () => {
    expect(showPlannedFrom('true')).toBe(true);
  });
});
