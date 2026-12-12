import {
  buildRollupTree,
  computeTermDueDate,
  resolveInvoiceDueDate,
  validateParentAssignment,
  creditCheck,
  ancestorsOf,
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
  // ids: 115 = Net 15, 130 = Net 30, 160 = Net 60, 190 = inactive Net 90
  const terms = {
    115: { ...net(15), active: true },
    130: { ...net(30), active: true },
    160: { ...net(60), active: true },
    190: { ...net(90), id: 190, active: false },
  } as any;
  const find = (id: number) => terms[id] || null;
  const create = (extra: any) =>
    resolveInvoiceDueDate({
      invoiceDate: '2026-01-01',
      findTerm: find,
      ...extra,
    });
  const edit = (extra: any) =>
    resolveInvoiceDueDate({
      isEdit: true,
      invoiceDate: '2026-01-01',
      oldInvoiceDate: '2026-01-01',
      oldTermId: 130,
      oldDueDate: '2026-01-31',
      customerTermId: 160,
      findTerm: find,
      ...extra,
    });

  describe('create', () => {
    it('uses the invoice term, then the customer term, then the company default', () => {
      expect(create({ dtoTermId: 115, customerTermId: 160 })).toEqual({
        dueDate: '2026-01-16',
        paymentTermId: 115,
      });
      expect(create({ customerTermId: 130, defaultTermId: 115 })).toEqual({
        dueDate: '2026-01-31',
        paymentTermId: 130,
      });
      expect(create({ defaultTermId: 115 })).toEqual({
        dueDate: '2026-01-16',
        paymentTermId: 115,
      });
    });

    it('with no term the invoice is due on its date', () => {
      expect(create({})).toEqual({
        dueDate: '2026-01-01',
        paymentTermId: null,
      });
    });

    it('an explicit due date wins and only a chosen term is stored', () => {
      expect(create({ dueDate: '2026-01-05', customerTermId: 130 })).toEqual({
        dueDate: '2026-01-05',
        paymentTermId: null,
      });
      expect(create({ dueDate: '2026-01-05', dtoTermId: 130 })).toEqual({
        dueDate: '2026-01-05',
        paymentTermId: 130,
      });
    });

    it('rejects unknown and inactive terms', () => {
      expect(() => create({ dtoTermId: 999 })).toThrow(
        ObCustomersError.PAYMENT_TERM_NOT_FOUND,
      );
      expect(() => create({ dtoTermId: 190 })).toThrow(
        ObCustomersError.PAYMENT_TERM_INACTIVE,
      );
    });

    it('treats a MySQL 0 as inactive', () => {
      const dbFind = (id: number) =>
        id === 191 ? { ...net(90), id: 191, active: 0 } : find(id);
      expect(() =>
        resolveInvoiceDueDate({
          invoiceDate: '2026-01-01',
          dtoTermId: 191,
          findTerm: dbFind as any,
        }),
      ).toThrow(ObCustomersError.PAYMENT_TERM_INACTIVE);
    });

    it('skips an inactive customer term', () => {
      expect(create({ customerTermId: 190, defaultTermId: 115 })).toEqual({
        dueDate: '2026-01-16',
        paymentTermId: 115,
      });
    });
  });

  describe('edit', () => {
    it('keeps the due date when neither invoice date nor term changed', () => {
      expect(edit({ oldDueDate: '2026-02-20' })).toEqual({
        dueDate: '2026-02-20',
        paymentTermId: 130,
      });
      expect(edit({ oldDueDate: '2026-02-20', dtoTermId: 130 })).toEqual({
        dueDate: '2026-02-20',
        paymentTermId: 130,
      });
    });

    it('recomputes when the invoice date changes', () => {
      expect(edit({ invoiceDate: '2026-03-01' })).toEqual({
        dueDate: '2026-03-31',
        paymentTermId: 130,
      });
    });

    it('recomputes when the term changes', () => {
      expect(edit({ dtoTermId: 115 })).toEqual({
        dueDate: '2026-01-16',
        paymentTermId: 115,
      });
    });

    it('null clears the term and keeps the due date', () => {
      expect(edit({ dtoTermId: null, invoiceDate: '2026-03-01' })).toEqual({
        dueDate: '2026-01-31',
        paymentTermId: null,
      });
    });

    it('does not pick up the customer term on an invoice without one', () => {
      expect(edit({ oldTermId: null, oldDueDate: '2026-01-09' })).toEqual({
        dueDate: '2026-01-09',
        paymentTermId: null,
      });
    });

    it('an inactive term already on the invoice may stay; a new one may not', () => {
      expect(
        edit({ oldTermId: 190, dtoTermId: 190, invoiceDate: '2026-01-02' }),
      ).toEqual({ dueDate: '2026-04-02', paymentTermId: 190 });
      expect(() => edit({ dtoTermId: 190 })).toThrow(
        ObCustomersError.PAYMENT_TERM_INACTIVE,
      );
    });

    it('an explicit due date wins and keeps the term', () => {
      expect(edit({ dueDate: '2026-05-05' })).toEqual({
        dueDate: '2026-05-05',
        paymentTermId: 130,
      });
    });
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

  it('noneZero keeps a parent whose children offset to zero', () => {
    const r = buildRollupTree(
      [
        { id: 1, displayName: 'P', parentId: null },
        { id: 2, displayName: 'J1', parentId: 1 },
        { id: 3, displayName: 'J2', parentId: 1 },
      ],
      (id) => ({ 1: 0, 2: 40, 3: -40 })[id],
      { noneZero: true },
    );
    expect(r.nodes.map((n) => n.id)).toEqual([1]);
    expect(r.nodes[0].children.map((n) => n.id)).toEqual([2, 3]);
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

describe('parent-chain walks never loop', () => {
  // 1 -> 2 -> 1 is a loop that a race could have written.
  const looped = new Map<number, number | null>([
    [1, 2],
    [2, 1],
    [3, null],
  ]);

  it('ancestorsOf stops at a loop and reports it', () => {
    expect(ancestorsOf(3, looped)).toEqual({ ids: [], cyclic: false });
    const r = ancestorsOf(1, looped);
    expect(r.cyclic).toBe(true);
    expect(r.ids).toEqual([2]);
  });

  it('ancestorsOf is capped on a very long chain', () => {
    const long = new Map<number, number | null>();
    for (let i = 1; i <= 500; i++) long.set(i, i + 1);
    expect(ancestorsOf(1, long).ids.length).toBeLessThanOrEqual(64);
  });

  it('validateParentAssignment rejects parenting under a looped chain', () => {
    expect(() =>
      validateParentAssignment({
        customerId: 3,
        parentId: 1,
        parents: looped,
        currency: () => 'USD',
      }),
    ).toThrow(ObCustomersError.PARENT_CUSTOMER_CYCLE);
  });

  it('validateParentAssignment terminates when the customer sits in a loop', () => {
    expect(() =>
      validateParentAssignment({
        customerId: 1,
        parentId: 3,
        parents: looped,
        currency: () => 'USD',
      }),
    ).toThrow(ObCustomersError.PARENT_CUSTOMER_CYCLE);
  });
});
