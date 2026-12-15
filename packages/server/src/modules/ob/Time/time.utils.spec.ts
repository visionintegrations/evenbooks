import {
  billableAmountCents,
  billableHoursCenti,
  centsToString,
  diffTimesheet,
  effectiveCostRate,
  laborCostCents,
  lineAmountCents,
  lockedFieldsChanged,
  matchTimeToLines,
  rateToMilli,
  resolveMinutes,
  resolveTimeInvoiceProject,
  timeProjectConflicts,
  timeInvoiceEntries,
  validateTimeForInvoice,
  validateTimeInvoiceCurrency,
  weekDatesOf,
} from './time.utils';

const errorType = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M7.2 time money rules (AR4)', () => {
  it.each([
    // minutes, rate, hours, amount
    [20, '100.00', '0.33', '33.00'],
    [450, '80.00', '7.50', '600.00'],
    [1, '60.00', '0.02', '1.20'],
    [10, '75.555', '0.17', '12.84'], // 0.17 × 75.555 = 12.84435
    [50, '99.99', '0.83', '82.99'], // 0.83 × 99.99 = 82.9917
    [30, '0', '0.50', '0.00'],
    [1440, '125.125', '24.00', '3003.00'],
    [3, '50.00', '0.05', '2.50'], // 3/60 = 0.05 exactly
    [1, '0.001', '0.02', '0.00'],
  ])('%i min @ %s → %s h → %s', (minutes, rate, hours, amount) => {
    expect(centsToString(billableHoursCenti(minutes))).toBe(hours);
    expect(centsToString(billableAmountCents(minutes, rate))).toBe(amount);
  });

  it('rounds half up at the cent', () => {
    // 0.50 h × 0.01 = 0.005 → 0.01
    expect(centsToString(billableAmountCents(30, '0.01'))).toBe('0.01');
    // 7 min = 0.11666 h → 0.12 h
    expect(centsToString(billableHoursCenti(7))).toBe('0.12');
  });

  it('labor cost = round(minutes × cost rate / 60, 2) without rounding hours first', () => {
    expect(centsToString(laborCostCents(450, '30.00'))).toBe('225.00');
    // 20 min @ 100 = 33.333 → 33.33 (hours-first would give 33.00)
    expect(centsToString(laborCostCents(20, '100'))).toBe('33.33');
    // 1 min @ 0.30 = 0.005 → 0.01
    expect(centsToString(laborCostCents(1, '0.30'))).toBe('0.01');
  });

  it('parses DECIMAL strings and numbers exactly', () => {
    expect(rateToMilli('80.000')).toBe(80000n);
    expect(rateToMilli(0.1 + 0.2)).toBe(300n);
    expect(rateToMilli('')).toBe(0n);
    expect(() => rateToMilli('-1')).toThrow();
    expect(lineAmountCents('0.33', '100.000')).toBe(3300n);
  });
});

describe('M7.2 duration', () => {
  it('uses minutes 1..1440', () => {
    expect(resolveMinutes({ minutes: 90 }).minutes).toBe(90);
    expect(errorType(() => resolveMinutes({ minutes: 0 }))).toBe(
      'TIME_INVALID_DURATION',
    );
    expect(errorType(() => resolveMinutes({ minutes: 1441 }))).toBe(
      'TIME_INVALID_DURATION',
    );
    expect(errorType(() => resolveMinutes({ minutes: 1.5 }))).toBe(
      'TIME_INVALID_DURATION',
    );
  });

  it('derives minutes from start, end and break', () => {
    const r = resolveMinutes({
      startTime: '8:00',
      endTime: '16:30',
      breakMinutes: 60,
    });
    expect(r).toEqual({
      minutes: 450,
      startTime: '08:00',
      endTime: '16:30',
      breakMinutes: 60,
    });
    expect(
      errorType(() => resolveMinutes({ startTime: '10:00', endTime: '09:00' })),
    ).toBe('TIME_INVALID_DURATION');
    expect(
      errorType(() =>
        resolveMinutes({
          startTime: '09:00',
          endTime: '10:00',
          breakMinutes: 60,
        }),
      ),
    ).toBe('TIME_INVALID_DURATION');
  });
});

describe('M7.2 effective cost rate', () => {
  const rows = [
    { costRate: '25.000', effectiveFrom: '2026-01-01' },
    { costRate: '30.000', effectiveFrom: '2026-07-01' },
    { costRate: '35.000', effectiveFrom: '2027-01-01' },
  ];
  it('picks the latest row on or before the date', () => {
    expect(effectiveCostRate(rows, '2025-12-31')).toBeNull();
    expect(effectiveCostRate(rows, '2026-01-01')).toBe('25.000');
    expect(effectiveCostRate(rows, '2026-06-30')).toBe('25.000');
    expect(effectiveCostRate(rows, '2026-07-01')).toBe('30.000');
    expect(effectiveCostRate([...rows].reverse(), '2027-03-01')).toBe('35.000');
  });
});

describe('M7.2 billing (AR3, AR5, AR6)', () => {
  const base = {
    id: 1,
    workerType: 'employee',
    workerId: 7,
    customerId: 10,
    itemId: 5,
    minutes: 450,
    billable: true,
    billRate: '80.000',
    status: 'unbilled',
    date: '2026-03-02',
    description: 'Cabinets',
  };

  it('validates pulled entries', () => {
    expect(() => validateTimeForInvoice([base], [1], 10)).not.toThrow();
    expect(errorType(() => validateTimeForInvoice([base], [1, 1], 10))).toBe(
      'TIME_ACTIVITY_DUPLICATE',
    );
    expect(errorType(() => validateTimeForInvoice([base], [2], 10))).toBe(
      'TIME_ACTIVITY_NOT_FOUND',
    );
    expect(errorType(() => validateTimeForInvoice([base], [1], 11))).toBe(
      'TIME_CUSTOMER_MISMATCH',
    );
    expect(
      errorType(() =>
        validateTimeForInvoice([{ ...base, billable: false }], [1], 10),
      ),
    ).toBe('TIME_ACTIVITY_NOT_BILLABLE');
    const billed = { ...base, status: 'billed', invoiceId: 99 };
    expect(errorType(() => validateTimeForInvoice([billed], [1], 10))).toBe(
      'TIME_ACTIVITY_NOT_UNBILLED',
    );
    expect(errorType(() => validateTimeForInvoice([billed], [1], 10, 99))).toBe(
      'TIME_ACTIVITY_DUPLICATE',
    );
  });

  it('defaults the invoice project from the time entries (AR3a)', () => {
    const a = { ...base, projectId: 3 };
    const b = { ...base, id: 2, projectId: 3 };
    // No header project: all entries share project 3, so the invoice takes it.
    expect(resolveTimeInvoiceProject([a, b], null)).toBe(3);
    expect(resolveTimeInvoiceProject([a], undefined)).toBe(3);
    // Same project on the header: kept.
    expect(resolveTimeInvoiceProject([a, b], 3)).toBe(3);
    // Entries without a project leave the header as it is.
    expect(resolveTimeInvoiceProject([base], null)).toBeNull();
    expect(resolveTimeInvoiceProject([base], 4)).toBe(4);
    expect(resolveTimeInvoiceProject([], 4)).toBe(4);
  });

  it('refuses time from another project than the invoice (AR3a)', () => {
    const a = { ...base, projectId: 3 };
    expect(errorType(() => resolveTimeInvoiceProject([a], 4))).toBe(
      'TIME_PROJECT_MISMATCH',
    );
    expect(
      errorType(() =>
        resolveTimeInvoiceProject([a, { ...base, id: 2, projectId: 5 }], null),
      ),
    ).toBe('TIME_PROJECTS_MIXED');
    // A project entry and a no-project entry would put both under one project.
    expect(
      errorType(() => resolveTimeInvoiceProject([a, { ...base, id: 2 }], null)),
    ).toBe('TIME_PROJECTS_MIXED');
    try {
      resolveTimeInvoiceProject([a], 4);
    } catch (e: any) {
      expect(e.httpStatus ?? e.status ?? 400).toBe(400);
    }
  });

  it('finds linked time whose project no longer matches the invoice', () => {
    const linked = [
      { ...base, id: 1, projectId: 3 },
      { ...base, id: 2, projectId: null },
      { ...base, id: 3, projectId: 4 },
    ];
    expect(timeProjectConflicts(linked, 3)).toEqual([3]);
    expect(timeProjectConflicts(linked, null)).toEqual([1, 3]);
  });

  it('builds one invoice line per entry', () => {
    const lines = timeInvoiceEntries(
      [base, { ...base, id: 2, minutes: 20, billRate: '100', description: '' }],
      3,
      new Map([['employee:7', 'Pat Lee']]),
    );
    expect(lines).toEqual([
      {
        index: 4,
        itemId: 5,
        description: '2026-03-02 - Pat Lee - Cabinets',
        quantity: 7.5,
        rate: 80,
      },
      {
        index: 5,
        itemId: 5,
        description: '2026-03-02 - Pat Lee',
        quantity: 0.33,
        rate: 100,
      },
    ]);
  });

  it('matches entries to lines by item, hours and rate, each line once', () => {
    const a2 = { ...base, id: 2 };
    const lines = [
      { index: 1, itemId: 5, quantity: '7.500', rate: '80.000' },
      { index: 2, itemId: 9, quantity: '7.500', rate: '80.000' },
    ];
    const m = matchTimeToLines([a2, base], lines);
    expect(m.get(1)).toBe(1);
    expect(m.has(2)).toBe(false);
    expect(
      matchTimeToLines(
        [base],
        [{ index: 3, itemId: 5, quantity: 7.5, rate: 81 }],
      ).size,
    ).toBe(0);
  });

  it('lists locked fields a billed entry may not change', () => {
    expect(lockedFieldsChanged(base, { description: 'x' })).toEqual([]);
    expect(lockedFieldsChanged(base, { billRate: 80, minutes: 450 })).toEqual(
      [],
    );
    expect(lockedFieldsChanged(base, { minutes: 460, itemId: 6 })).toEqual([
      'itemId',
      'minutes',
    ]);
  });
});

describe('M7.2 timesheet diff', () => {
  const week = weekDatesOf('2026-03-04', 1);
  it('computes week dates from the company week start', () => {
    expect(week).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(weekDatesOf('2026-03-04', 0)[0]).toBe('2026-03-01');
    expect(weekDatesOf('2026-03-01', 1)[0]).toBe('2026-02-23');
  });

  it('inserts, updates and deletes unbilled cells; keeps billed', () => {
    const existing = [
      { id: 1, date: '2026-03-02', status: 'unbilled', billable: true },
      { id: 2, date: '2026-03-03', status: 'unbilled', billable: true },
      { id: 3, date: '2026-03-04', status: 'billed', billable: true },
      { id: 4, date: '2026-03-05', status: 'unbilled', billable: false },
    ];
    const r = diffTimesheet(
      existing,
      [
        { id: 1, date: '2026-03-02', minutes: 120 },
        { id: 2, date: '2026-03-03', minutes: 0 },
        { date: '2026-03-06', minutes: 60 },
        { date: '2026-03-07', minutes: 0 },
      ],
      week,
    );
    expect(r.updates.map((c) => c.id)).toEqual([1]);
    expect(r.inserts.map((c) => c.date)).toEqual(['2026-03-06']);
    expect(r.deletes.sort()).toEqual([2, 4]);
  });

  it('refuses cells outside the week, unknown ids and deleting billed cells', () => {
    const existing = [
      { id: 3, date: '2026-03-04', status: 'billed', billable: true },
    ];
    expect(
      errorType(() =>
        diffTimesheet(existing, [{ date: '2026-03-09', minutes: 5 }], week),
      ),
    ).toBe('TIME_TIMESHEET_DATE_OUTSIDE_WEEK');
    expect(
      errorType(() =>
        diffTimesheet(
          existing,
          [{ id: 99, date: '2026-03-04', minutes: 5 }],
          week,
        ),
      ),
    ).toBe('TIME_TIMESHEET_ENTRY_UNKNOWN');
    expect(
      errorType(() =>
        diffTimesheet(
          existing,
          [{ id: 3, date: '2026-03-04', minutes: 0 }],
          week,
        ),
      ),
    ).toBe('TIME_ACTIVITY_BILLED');
    const many = Array.from({ length: 201 }, () => ({
      date: '2026-03-02',
      minutes: 1,
    }));
    expect(errorType(() => diffTimesheet([], many, week))).toBe(
      'TIME_TIMESHEET_TOO_LARGE',
    );
  });
});

/** Evenbooks M8-FX R16: time carries home-currency rates, so it is not billed onto a foreign invoice. */
describe('validateTimeInvoiceCurrency (R16)', () => {
  it('refuses time on an invoice for a foreign-currency customer', () => {
    expect(errorType(() => validateTimeInvoiceCurrency('EUR', 'USD'))).toBe(
      'TIME_FOREIGN_CURRENCY_UNSUPPORTED',
    );
  });

  it('allows the home currency (or a customer without a currency)', () => {
    expect(() => validateTimeInvoiceCurrency('USD', 'USD')).not.toThrow();
    expect(() => validateTimeInvoiceCurrency(null, 'USD')).not.toThrow();
  });
});
