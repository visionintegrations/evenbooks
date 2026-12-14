import {
  build1099Detail,
  build1099Summary,
  ReportInput,
  summaryToCsv,
} from './vendor1099.report';

const CHECKING = 1;
const CARD = 2;
const LABOR = 10;
const RENT = 11;
const SUPPLIES = 12;
const V = 100;
const UNTRACKED = 101;
const V2 = 102;

function baseInput(): ReportInput {
  return {
    year: 2026,
    vendors: new Map([
      [V, { id: V, name: 'Vendor V', taxIdType: 'ein', taxIdLast4: '1234' }],
      [V2, { id: V2, name: 'Small Vendor', taxIdType: null, taxIdLast4: null }],
    ]),
    accountBoxes: new Map([
      [LABOR, 'NEC-1'],
      [RENT, 'MISC-1'],
    ]),
    accounts: new Map([
      [CHECKING, { name: 'Checking', type: 'bank' }],
      [CARD, { name: 'Company card', type: 'credit-card' }],
      [LABOR, { name: 'Contract labor', type: 'expense' }],
      [RENT, { name: 'Rent', type: 'expense' }],
      [SUPPLIES, { name: 'Supplies', type: 'expense' }],
    ]),
    expenses: [],
    billPayments: [],
    vendorCredits: [],
  };
}

/** The design note's worked example. */
function workedExample(): ReportInput {
  const input = baseInput();
  input.billPayments.push({
    id: 1,
    number: 'BP-1',
    date: '2026-01-10',
    vendorId: V,
    paymentAccountId: CHECKING,
    voided: false,
    entries: [
      {
        billId: 50,
        billNumber: 'B-1',
        billVoided: false,
        amountCents: 50000n,
        lines: [
          { index: 1, accountId: LABOR, weight: 600000n },
          { index: 2, accountId: RENT, weight: 400000n },
        ],
        otherWeight: 0n,
      },
    ],
  });
  input.expenses.push(
    {
      id: 7,
      number: 'CHK-1',
      date: '2026-03-01',
      vendorId: V,
      paymentAccountId: CHECKING,
      published: true,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 200000n }],
    },
    {
      id: 8,
      number: 'CARD-1',
      date: '2026-04-01',
      vendorId: V,
      paymentAccountId: CARD,
      published: true,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 90000n }],
    },
  );
  return input;
}

describe('M7-3a 1099 report', () => {
  it('reproduces the worked example (NEC-1 2,300.00, MISC-1 200.00)', () => {
    const summary = build1099Summary(workedExample(), 'all');
    const v = summary.vendors.find((r) => r.vendor_id === V)!;
    expect(v.boxes['NEC-1']).toBe(2300);
    expect(v.boxes['MISC-1']).toBe(200);
    expect(v.total).toBe(2500);
    expect(v.tax_id_masked).toBe('**-***1234');
    expect(v.missing_tax_id).toBe(false);
  });

  it('lists the credit-card expense under excluded', () => {
    const detail = build1099Detail(workedExample());
    expect(detail.excluded).toEqual([
      expect.objectContaining({
        document_type: 'expense',
        document_id: 8,
        reason: 'credit_card',
        amount: 900,
      }),
    ]);
    expect(detail.rows.some((r) => r.document_id === 8)).toBe(false);
  });

  it('allocates a bill payment across the bill lines', () => {
    const detail = build1099Detail(workedExample());
    const bp = detail.rows.filter((r) => r.document_type === 'bill_payment');
    expect(bp.map((r) => [r.box, r.amount])).toEqual([
      ['NEC-1', 300],
      ['MISC-1', 200],
    ]);
    expect(bp[0]).toMatchObject({ bill_id: 50, bill_number: 'B-1' });
  });

  it('spreads 100.00 over three equal lines so the parts sum exactly', () => {
    const input = baseInput();
    input.billPayments.push({
      id: 2,
      number: 'BP-2',
      date: '2026-02-01',
      vendorId: V,
      paymentAccountId: CHECKING,
      voided: false,
      entries: [
        {
          billId: 51,
          billNumber: 'B-2',
          billVoided: false,
          amountCents: 10000n,
          lines: [
            { index: 1, accountId: LABOR, weight: 1000n },
            { index: 2, accountId: LABOR, weight: 1000n },
            { index: 3, accountId: RENT, weight: 1000n },
          ],
          otherWeight: 0n,
        },
      ],
    });
    const detail = build1099Detail(input);
    expect(detail.rows.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(detail.allocation_checks).toEqual([
      {
        bill_payment_id: 2,
        bill_id: 51,
        payment_amount: 100,
        allocated_total: 100,
      },
    ]);
  });

  it('gives tax, discount and unmapped lines their share without reporting it', () => {
    const input = baseInput();
    input.billPayments.push({
      id: 3,
      number: 'BP-3',
      date: '2026-02-01',
      vendorId: V,
      paymentAccountId: CHECKING,
      voided: false,
      entries: [
        {
          billId: 52,
          billNumber: 'B-3',
          billVoided: false,
          amountCents: 110000n,
          lines: [
            { index: 1, accountId: LABOR, weight: 500000n },
            { index: 2, accountId: SUPPLIES, weight: 500000n },
          ],
          otherWeight: 100000n, // sales tax on the bill
        },
      ],
    });
    const detail = build1099Detail(input);
    expect(detail.rows).toHaveLength(1);
    expect(detail.rows[0]).toMatchObject({ box: 'NEC-1', amount: 500 });
    expect(detail.allocation_checks[0].allocated_total).toBe(1100);
  });

  it('leaves out voided payments, voided bills and draft expenses', () => {
    const input = workedExample();
    input.billPayments[0].voided = true;
    input.expenses.push({
      id: 9,
      number: 'DRAFT',
      date: '2026-05-01',
      vendorId: V,
      paymentAccountId: CHECKING,
      published: false,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 1000n }],
    });
    input.expenses.push({
      id: 10,
      number: 'VOID',
      date: '2026-05-02',
      vendorId: V,
      paymentAccountId: CHECKING,
      published: true,
      voided: true,
      lines: [{ index: 1, accountId: RENT, amountCents: 1000n }],
    });
    const detail = build1099Detail(input);
    const v = build1099Summary(input, 'all').vendors.find(
      (r) => r.vendor_id === V,
    )!;
    expect(v.boxes['NEC-1']).toBe(2000);
    expect(v.boxes['MISC-1']).toBe(0);
    expect(
      detail.excluded.map((e) => [e.document_type, e.document_id, e.reason]),
    ).toEqual([
      ['bill_payment', 1, 'voided'],
      ['bill_payment', 1, 'voided'],
      ['expense', 8, 'credit_card'],
      ['expense', 9, 'draft'],
      ['expense', 10, 'voided'],
    ]);

    const voidedBill = workedExample();
    voidedBill.billPayments[0].entries[0].billVoided = true;
    expect(
      build1099Detail(voidedBill).excluded.filter((e) => e.reason === 'voided'),
    ).toHaveLength(2);
  });

  it('never shows untracked vendors or unmapped accounts', () => {
    const input = workedExample();
    input.expenses.push(
      {
        id: 11,
        number: 'U',
        date: '2026-06-01',
        vendorId: UNTRACKED,
        paymentAccountId: CHECKING,
        published: true,
        voided: false,
        lines: [{ index: 1, accountId: LABOR, amountCents: 99900n }],
      },
      {
        id: 12,
        number: 'S',
        date: '2026-06-02',
        vendorId: V,
        paymentAccountId: CARD,
        published: true,
        voided: false,
        lines: [{ index: 1, accountId: SUPPLIES, amountCents: 5000n }],
      },
    );
    const detail = build1099Detail(input);
    const all = [...detail.rows, ...detail.excluded];
    expect(all.some((r) => r.vendor_id === UNTRACKED)).toBe(false);
    expect(all.some((r) => r.document_id === 12)).toBe(false);
    expect(
      build1099Summary(input, 'all').vendors.map((v) => v.vendor_id),
    ).not.toContain(UNTRACKED);
  });

  it('lists vendor-credit applications as excluded (not cash)', () => {
    const input = baseInput();
    input.vendorCredits.push({
      id: 30,
      number: 'VC-1',
      date: '2026-07-01',
      vendorId: V,
      voided: false,
      applications: [
        {
          billId: 60,
          billNumber: 'B-6',
          billVoided: false,
          amountCents: 20000n,
          lines: [{ index: 1, accountId: LABOR, weight: 1n }],
          otherWeight: 0n,
        },
      ],
    });
    const detail = build1099Detail(input);
    expect(detail.rows).toHaveLength(0);
    expect(detail.excluded).toEqual([
      expect.objectContaining({ reason: 'vendor_credit', amount: 200 }),
    ]);
  });

  it('summary totals equal the sum of detail rows per vendor', () => {
    const input = workedExample();
    const detail = build1099Detail(input);
    for (const v of build1099Summary(input, 'all').vendors) {
      const rows = detail.rows.filter((r) => r.vendor_id === v.vendor_id);
      const cents = rows.reduce((s, r) => s + Math.round(r.amount * 100), 0);
      expect(Math.round(v.total * 100)).toBe(cents);
    }
  });

  it('hides vendors below the threshold with include=above_threshold', () => {
    const input = workedExample();
    input.expenses.push({
      id: 13,
      number: 'SMALL',
      date: '2026-08-01',
      vendorId: V2,
      paymentAccountId: CHECKING,
      published: true,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 199999n }],
    });
    const all = build1099Summary(input, 'all');
    expect(all.vendors.map((v) => v.vendor_id).sort()).toEqual([V, V2]);
    const small = all.vendors.find((v) => v.vendor_id === V2)!;
    expect(small.above_threshold).toBe(false);
    expect(small.missing_tax_id).toBe(true);
    const above = build1099Summary(input, 'above_threshold');
    expect(above.vendors.map((v) => v.vendor_id)).toEqual([V]);
    expect(above.thresholds['NEC-1']).toBe(2000);
  });

  it('counts a box that reaches the threshold exactly', () => {
    const input = baseInput();
    input.expenses.push({
      id: 14,
      number: 'EXACT',
      date: '2026-08-01',
      vendorId: V2,
      paymentAccountId: CHECKING,
      published: true,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 200000n }],
    });
    const row = build1099Summary(input, 'above_threshold').vendors[0];
    expect(row.vendor_id).toBe(V2);
    expect(row.above_threshold).toBe(true);
  });

  it('uses the 600 threshold for 2025', () => {
    const input = baseInput();
    input.year = 2025;
    input.expenses.push({
      id: 15,
      number: 'E',
      date: '2025-08-01',
      vendorId: V2,
      paymentAccountId: CHECKING,
      published: true,
      voided: false,
      lines: [{ index: 1, accountId: LABOR, amountCents: 60000n }],
    });
    const s = build1099Summary(input, 'above_threshold');
    expect(s.thresholds['NEC-1']).toBe(600);
    expect(s.vendors.map((v) => v.vendor_id)).toEqual([V2]);
  });

  it('writes CSV with masked IDs unless full IDs are passed in', () => {
    const summary = build1099Summary(workedExample(), 'all');
    const masked = summaryToCsv(summary, new Map());
    const lines = masked.trim().split('\r\n');
    expect(lines[0]).toContain('Tax ID');
    expect(lines[0]).toContain('NEC-1');
    expect(masked).toContain('**-***1234');
    expect(masked).not.toContain('121234');
    const full = summaryToCsv(summary, new Map([[V, '121231234']]));
    expect(full).toContain('12-1231234');
  });

  it('guards CSV text cells against formula injection', () => {
    const input = workedExample();
    input.vendors.get(V)!.name = '=HYPERLINK("x")';
    const csv = summaryToCsv(build1099Summary(input, 'all'), new Map());
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
