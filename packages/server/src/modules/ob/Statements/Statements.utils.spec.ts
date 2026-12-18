import {
  agingBuckets,
  buildActivity,
  buildOpenItems,
  matchesBalanceStatus,
  resolveStatementParams,
} from './Statements.utils';
import { StatementsPdfService } from './StatementsPdf.service';

const row = (
  date: string,
  referenceType: string,
  referenceId: number,
  debit: number,
  credit: number,
  id: number,
) => ({
  id,
  date,
  referenceType,
  referenceId,
  debit,
  credit,
  transactionNumber: `N${referenceId}`,
});

// Worked example from the design note.
const rows = [
  row('2026-11-20', 'SaleInvoice', 1, 100, 0, 1),
  row('2026-12-05', 'SaleInvoice', 2, 270, 0, 2),
  row('2026-12-10', 'PaymentReceive', 3, 0, 150, 3),
  row('2026-12-12', 'PaymentReceive', 4, 0, 40, 4),
];

describe('resolveStatementParams', () => {
  it('defaults dates and validates the range', () => {
    expect(
      resolveStatementParams({
        statementType: 'balance_forward',
        statementDate: '2026-12-31',
      }),
    ).toEqual({
      statementType: 'balance_forward',
      statementDate: '2026-12-31',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
    });
    expect(
      resolveStatementParams({
        statementType: 'open_item',
        statementDate: '2026-12-31',
      }),
    ).toEqual({
      statementType: 'open_item',
      statementDate: '2026-12-31',
      startDate: null,
      endDate: '2026-12-31',
    });
    expect(() =>
      resolveStatementParams({
        statementType: 'transaction',
        startDate: '2026-12-31',
        endDate: '2026-12-01',
      }),
    ).toThrow();
  });
});

describe('buildActivity', () => {
  it('balance forward: opening + activity = ending', () => {
    const a = buildActivity(rows, '2026-12-01');
    expect(a.openingBalance).toBe(100);
    expect(a.lines.map((l) => [l.type, l.amount, l.balance])).toEqual([
      ['Invoice', 270, 370],
      ['Payment', -150, 220],
      ['Payment', -40, 180],
    ]);
    expect(a.endingBalance).toBe(180);
    expect(a.totalCharges).toBe(270);
    expect(a.totalCredits).toBe(190);
  });

  it('groups the rows of one transaction and drops zero-net ones', () => {
    const a = buildActivity(
      [
        row('2026-12-05', 'SaleInvoice', 2, 100.1, 0, 5),
        row('2026-12-05', 'SaleInvoice', 2, 0.2, 0, 6),
        row('2026-12-06', 'ManualJournal', 7, 10, 10, 7),
      ],
      '2026-12-01',
    );
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0].amount).toBe(100.3);
    expect(a.endingBalance).toBe(100.3);
  });
});

describe('open items and aging', () => {
  const invoices = [
    {
      id: 1,
      invoiceNo: 'I1',
      invoiceDate: '2026-08-01',
      dueDate: '2026-08-15',
      totalLocal: 100,
      dueAmountLocal: 100,
    },
    {
      id: 2,
      invoiceNo: 'I2',
      invoiceDate: '2026-12-05',
      dueDate: '2026-12-20',
      totalLocal: 270,
      dueAmountLocal: 120,
    },
    {
      id: 3,
      invoiceNo: 'I3',
      invoiceDate: '2026-11-01',
      dueDate: '2026-11-15',
      totalLocal: 50,
      dueAmountLocal: 50,
    },
  ];
  const credits = [
    {
      id: 4,
      kind: 'payment' as const,
      number: 'P4',
      date: '2026-12-12',
      originalLocal: 40,
      openLocal: 40,
    },
  ];

  it('sums open invoices less credits', () => {
    const o = buildOpenItems(invoices, credits);
    expect(o.total).toBe(230);
    expect(o.lines.map((l) => l.openBalance)).toEqual([100, 50, 120, -40]);
  });

  it('buckets by days past due and nets credits', () => {
    const a = agingBuckets(invoices, credits, '2026-12-31');
    expect(a).toEqual({
      current: 0,
      days1To30: 120,
      days31To60: 50,
      days61To90: 0,
      days91Plus: 100,
      unappliedCredits: -40,
      total: 230,
    });
    expect(agingBuckets(invoices, [], '2026-12-20').current).toBe(120);
  });

  it('filters recipients by balance status', () => {
    expect(matchesBalanceStatus('all', 0, false)).toBe(true);
    expect(matchesBalanceStatus('open', 0, false)).toBe(false);
    expect(matchesBalanceStatus('open', 5, false)).toBe(true);
    expect(matchesBalanceStatus('overdue', 5, false)).toBe(false);
    expect(matchesBalanceStatus('overdue', 5, true)).toBe(true);
  });
});

describe('StatementsPdfService.table', () => {
  const base = {
    customer: { id: 1, displayName: 'A <b>', email: null, currencyCode: 'USD' },
    statementDate: '2026-12-31',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    currencyCode: 'USD',
    aging: {
      current: 0,
      days1To30: 0,
      days31To60: 0,
      days61To90: 0,
      days91Plus: 0,
      unappliedCredits: 0,
      total: 180,
    },
    reconciliation: { ledgerBalance: 180, openItemTotal: 180, difference: 0 },
  };
  it('renders balance forward with a forward line and amount due', () => {
    const a = buildActivity(rows, '2026-12-01');
    const t = StatementsPdfService.table({
      ...base,
      statementType: 'balance_forward',
      openingBalance: a.openingBalance,
      lines: a.lines,
      openItems: [],
      totalCharges: a.totalCharges,
      totalCredits: a.totalCredits,
      endingBalance: a.endingBalance,
    } as any);
    expect(t.rows[0].cells[1].value).toBe('Balance forward');
    const due = t.rows.find((r) => r.cells[1].value === 'Amount due');
    expect(due.cells[4].value).toBe('180.00');
  });
});

describe('StatementsPdfService.pdf', () => {
  it('prints the customer name in the heading with its characters escaped once', async () => {
    let html = '';
    const chromiumly = {
      convertHtmlContent: jest.fn(async (content: string) => {
        html = content;
        return Buffer.from('pdf');
      }),
    };
    const tenancyContext = {
      getTenantMetadata: jest.fn(async () => ({ name: 'Org' })),
    };
    const service = new StatementsPdfService(
      chromiumly as any,
      tenancyContext as any,
    );
    await service.pdf({
      customer: {
        id: 1,
        displayName: 'Smith & Co <West>',
        email: null,
        currencyCode: 'USD',
      },
      statementType: 'open_item',
      statementDate: '2026-12-31',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      currencyCode: 'USD',
      openingBalance: 0,
      lines: [],
      openItems: [
        {
          date: '2026-12-01',
          type: 'Invoice',
          number: 'A&B <1>',
          dueDate: '2026-12-31',
          originalAmount: 10,
          openBalance: 10,
        },
      ],
      totalCharges: 0,
      totalCredits: 0,
      endingBalance: 0,
      aging: {
        current: 0,
        days1To30: 0,
        days31To60: 0,
        days61To90: 0,
        days91Plus: 0,
        unappliedCredits: 0,
        total: 0,
      },
      reconciliation: { ledgerBalance: 0, openItemTotal: 0, difference: 0 },
    } as any);
    expect(html).toContain('Smith &amp; Co &lt;West&gt;');
    // Line descriptions are printed as text, escaped once.
    expect(html).toContain('<span>Invoice #A&amp;B &lt;1&gt;</span>');
    expect(html).not.toContain('&amp;amp;');
    expect(html).not.toContain('&amp;lt;');
  });
});
