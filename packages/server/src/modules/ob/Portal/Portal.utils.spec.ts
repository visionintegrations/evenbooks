import {
  PORTAL_RULE_ERRORS,
  PortalRuleError,
  portalInvoiceSummary,
  resolveStatementRange,
} from './Portal.utils';

/**
 * Evenbooks M7b: the customer portal's pure rules. Balances are summed in integer milli-units (no
 * floats), voided and draft invoices never appear, paid invoices are limited to the last 12 months,
 * and a statement range is at most 24 months.
 */
describe('portalInvoiceSummary', () => {
  const today = '2026-06-15';
  const inv = (over: Record<string, unknown>) => ({
    id: 1,
    invoiceNo: 'INV-1',
    invoiceDate: '2026-06-01',
    dueDate: '2026-06-30',
    total: 100,
    dueAmount: 100,
    delivered: true,
    voided: false,
    ...over,
  });

  it('splits open and paid invoices and sums balances exactly', () => {
    const s = portalInvoiceSummary(
      [
        inv({ id: 1, total: 0.1, dueAmount: 0.1 }),
        inv({ id: 2, total: 0.2, dueAmount: 0.2 }),
        inv({ id: 3, total: 50, dueAmount: 0 }),
      ],
      today,
    );
    expect(s.openInvoices.map((i) => i.id)).toEqual([1, 2]);
    expect(s.paidInvoices.map((i) => i.id)).toEqual([3]);
    // 0.1 + 0.2 must be exactly 0.3 (fixed decimal, not float addition).
    expect(s.openBalance).toBe(0.3);
    expect(s.paidInvoices[0].status).toBe('paid');
  });

  it('marks invoices past their due date as overdue and sums them', () => {
    const s = portalInvoiceSummary(
      [
        inv({ id: 1, dueDate: '2026-06-14', dueAmount: 40.5 }),
        inv({ id: 2, dueDate: '2026-06-15', dueAmount: 10 }),
      ],
      today,
    );
    expect(s.openInvoices.find((i) => i.id === 1)?.status).toBe('overdue');
    // Due today is not overdue yet.
    expect(s.openInvoices.find((i) => i.id === 2)?.status).toBe('open');
    expect(s.overdueBalance).toBe(40.5);
    expect(s.openBalance).toBe(50.5);
  });

  it('never lists voided or unsent (draft) invoices', () => {
    const s = portalInvoiceSummary(
      [inv({ id: 1, voided: true }), inv({ id: 2, delivered: false })],
      today,
    );
    expect(s.openInvoices).toEqual([]);
    expect(s.paidInvoices).toEqual([]);
    expect(s.openBalance).toBe(0);
  });

  it('lists paid invoices of the last 12 months only', () => {
    const s = portalInvoiceSummary(
      [
        inv({ id: 1, invoiceDate: '2025-06-15', dueAmount: 0 }),
        inv({ id: 2, invoiceDate: '2025-06-14', dueAmount: 0 }),
      ],
      today,
    );
    expect(s.paidInvoices.map((i) => i.id)).toEqual([1]);
  });

  it('returns only whitelisted fields', () => {
    const s = portalInvoiceSummary(
      [inv({ id: 1, internalNote: 'secret', costAccountId: 9 })],
      today,
    );
    expect(Object.keys(s.openInvoices[0]).sort()).toEqual(
      [
        'balanceDue',
        'dueDate',
        'id',
        'invoiceDate',
        'invoiceNo',
        'status',
        'total',
      ].sort(),
    );
  });
});

describe('resolveStatementRange', () => {
  const today = '2026-06-15';

  it('defaults to the last 3 months ending today', () => {
    expect(resolveStatementRange({}, today)).toEqual({
      from: '2026-03-15',
      to: '2026-06-15',
    });
  });

  it('accepts a range of exactly 24 months', () => {
    expect(
      resolveStatementRange({ from: '2024-06-15', to: '2026-06-15' }, today),
    ).toEqual({ from: '2024-06-15', to: '2026-06-15' });
  });

  it.each([
    ['longer than 24 months', { from: '2024-06-14', to: '2026-06-15' }],
    ['inverted', { from: '2026-06-16', to: '2026-06-15' }],
    ['malformed', { from: '2026-13-01', to: '2026-06-15' }],
    ['not a date', { from: 'yesterday' }],
  ])('refuses a range that is %s', (_label, q) => {
    let err: unknown;
    try {
      resolveStatementRange(q as any, today);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PortalRuleError);
    expect((err as PortalRuleError).code).toBe(
      PORTAL_RULE_ERRORS.STATEMENT_RANGE_INVALID,
    );
  });
});
