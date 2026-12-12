import {
  buildRollupTree,
  computeTermDueDate,
  resolveInvoiceDueDate,
  validateParentAssignment,
  creditCheck,
  ObCustomersError,
} from './ObCustomers.utils';

const net = (days: number) =>
  ({ id: days + 100, type: 'days', dueDays: days }) as any;

describe('computeTermDueDate', () => {
  it('adds the term days to the invoice date', () => {
    expect(computeTermDueDate(net(30), '2026-01-15')).toBe('2026-02-14');
    expect(computeTermDueDate(net(15), '2026-12-20')).toBe('2027-01-04');
  });

  it('due on receipt is the invoice date', () => {
    expect(computeTermDueDate(net(0), '2026-03-01')).toBe('2026-03-01');
  });

  it('day-of-month term falls this month when far enough ahead', () => {
    const term = {
      type: 'day_of_month',
      dayOfMonth: 25,
      dueNextMonthWithinDays: 5,
    } as any;
    expect(computeTermDueDate(term, '2026-03-10')).toBe('2026-03-25');
  });

  it('day-of-month term rolls to next month inside the cut-off window', () => {
    const term = {
      type: 'day_of_month',
      dayOfMonth: 25,
      dueNextMonthWithinDays: 5,
    } as any;
    expect(computeTermDueDate(term, '2026-03-22')).toBe('2026-04-25');
    expect(computeTermDueDate(term, '2026-03-28')).toBe('2026-04-25');
  });

  it('day-of-month term clamps to the month length', () => {
    const term = {
      type: 'day_of_month',
      dayOfMonth: 31,
      dueNextMonthWithinDays: 0,
    } as any;
    expect(computeTermDueDate(term, '2026-02-03')).toBe('2026-02-28');
    expect(computeTermDueDate(term, '2028-02-03')).toBe('2028-02-29');
  });
});

describe('resolveInvoiceDueDate', () => {
  const terms = { 30: net(30), 15: net(15), 60: net(60) } as any;
  const find = (id: number) => terms[id - 100] || null;

  it('an explicit due date always wins', () => {
    const r = resolveInvoiceDueDate({
      invoiceDate: '2026-01-01',
      dueDate: '2026-01-05',
      dtoTermId: 130,
      findTerm: find,
    });
    expect(r).toEqual({ dueDate: '2026-01-05', paymentTermId: 130 });
  });

  it('uses the invoice term, then the stored term, then customer, then company default', () => {
    const base = { invoiceDate: '2026-01-01', findTerm: find };
    expect(
      resolveInvoiceDueDate({ ...base, dtoTermId: 115, customerTermId: 160 }),
    ).toEqual({ dueDate: '2026-01-16', paymentTermId: 115 });
    expect(
      resolveInvoiceDueDate({ ...base, oldTermId: 160, customerTermId: 115 }),
    ).toEqual({ dueDate: '2026-03-02', paymentTermId: 160 });
    expect(
      resolveInvoiceDueDate({
        ...base,
        customerTermId: 130,
        defaultTermId: 115,
      }),
    ).toEqual({ dueDate: '2026-01-31', paymentTermId: 130 });
    expect(resolveInvoiceDueDate({ ...base, defaultTermId: 115 })).toEqual({
      dueDate: '2026-01-16',
      paymentTermId: 115,
    });
  });

  it('falls back to the old due date, then the invoice date', () => {
    expect(
      resolveInvoiceDueDate({
        invoiceDate: '2026-01-01',
        oldDueDate: '2026-02-01',
        findTerm: find,
      }),
    ).toEqual({ dueDate: '2026-02-01', paymentTermId: null });
    expect(
      resolveInvoiceDueDate({ invoiceDate: '2026-01-01', findTerm: find }),
    ).toEqual({ dueDate: '2026-01-01', paymentTermId: null });
  });

  it('rejects an unknown invoice term', () => {
    expect(() =>
      resolveInvoiceDueDate({
        invoiceDate: '2026-01-01',
        dtoTermId: 999,
        findTerm: find,
      }),
    ).toThrow(ObCustomersError.PAYMENT_TERM_NOT_FOUND);
  });
});

describe('validateParentAssignment', () => {
  // 1 <- 2 <- 3 <- 4 <- 5 (5 is four levels below 1)
  const parents = new Map<number, number | null>([
    [1, null],
    [2, 1],
    [3, 2],
    [4, 3],
    [5, 4],
    [6, null],
    [7, 6],
  ]);
  const currency = (id: number) => (id === 9 ? 'EUR' : 'USD');
  const v = (customerId: number, parentId: number) =>
    validateParentAssignment({ customerId, parentId, parents, currency });

  it('accepts a valid parent', () => {
    expect(() => v(6, 1)).not.toThrow();
    expect(() => v(8, 4)).not.toThrow();
  });
  it('rejects self, cycles and depth beyond four sub-levels', () => {
    expect(() => v(1, 1)).toThrow(ObCustomersError.PARENT_CUSTOMER_SELF);
    expect(() => v(1, 3)).toThrow(ObCustomersError.PARENT_CUSTOMER_CYCLE);
    expect(() => v(8, 5)).toThrow(ObCustomersError.SUB_CUSTOMER_DEPTH_EXCEEDED);
    // moving 6 (which has child 7) under 4 puts 7 five levels down
    expect(() => v(6, 4)).toThrow(ObCustomersError.SUB_CUSTOMER_DEPTH_EXCEEDED);
  });
  it('rejects a parent in another currency', () => {
    expect(() => v(9, 1)).toThrow(
      ObCustomersError.SUB_CUSTOMER_CURRENCY_MISMATCH,
    );
  });
});

describe('buildRollupTree', () => {
  const customers = [
    { id: 1, displayName: 'Parent Co', parentId: null },
    { id: 2, displayName: 'Job A', parentId: 1 },
    { id: 3, displayName: 'Job A-1', parentId: 2 },
    { id: 4, displayName: 'Solo', parentId: null },
  ];
  const own = { 1: 100, 2: 50.25, 3: 10, 4: 7 } as Record<number, number>;

  it('nests sub-customers and rolls totals up without double counting', () => {
    const r = buildRollupTree(customers, (id) => own[id] || 0);
    expect(r.total).toBeCloseTo(167.25, 5);
    const parent = r.nodes.find((n) => n.id === 1);
    expect(parent.total).toBeCloseTo(160.25, 5);
    expect(parent.children[0].total).toBeCloseTo(60.25, 5);
    expect(parent.children[0].children[0].depth).toBe(2);
  });

  it('can drop zero branches', () => {
    const r = buildRollupTree(customers, (id) => (id === 4 ? 0 : own[id]), {
      noneZero: true,
    });
    expect(r.nodes.map((n) => n.id)).toEqual([1]);
  });
});

describe('creditCheck', () => {
  it('warns for the customer and ancestors over limit but never blocks', () => {
    const r = creditCheck({
      chain: [
        { id: 2, displayName: 'Job', creditLimit: 100, openBalance: 80 },
        { id: 1, displayName: 'Parent', creditLimit: 1000, openBalance: 900 },
        { id: 0, displayName: 'NoLimit', creditLimit: null, openBalance: 5 },
      ],
      amount: 50,
    });
    expect(r.blocked).toBe(false);
    expect(r.warnings.map((w) => w.customerId)).toEqual([2]);
    expect(r.warnings[0].overBy).toBeCloseTo(30, 5);
  });
});
