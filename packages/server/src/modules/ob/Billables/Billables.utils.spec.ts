import {
  BillableError,
  billEntryCostMilli,
  billedLineViolation,
  chargeInvoiceEntries,
  desiredCharges,
  keepItemlessLineAccounts,
  markupMilli,
  parseMarkupPercent,
  planRebuild,
  rematchCharges,
  validateBillableLines,
} from './Billables.utils';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('Evenbooks M7-3b billable utils', () => {
  describe('markup maths (fixed decimals)', () => {
    it('10 % of 200.00 is 20.00', () => {
      expect(markupMilli(200_000, 10_000)).toBe(20_000);
    });
    it('rounds half up to the cent', () => {
      // 33.33 × 12.5 % = 4.16625 -> 4.17
      expect(markupMilli(33_330, 12_500)).toBe(4_170);
      // 0.05 × 10 % = 0.005 -> 0.01
      expect(markupMilli(50, 10_000)).toBe(10);
      // 0.04 × 10 % = 0.004 -> 0.00
      expect(markupMilli(40, 10_000)).toBe(0);
    });
    it('does not lose precision on large amounts', () => {
      // 9,999,999,999.99 × 999.999 %
      expect(markupMilli(9_999_999_999_990, 999_999)).toBe(99_999_899_999_900);
    });
    it('0 % is no markup', () => {
      expect(markupMilli(123_450, 0)).toBe(0);
    });
    it('rejects a markup below 0 or above 1000 %', () => {
      expect(code(() => parseMarkupPercent(-1))).toBe(
        BillableError.BILLABLE_MARKUP_INVALID,
      );
      expect(code(() => parseMarkupPercent(1000.001))).toBe(
        BillableError.BILLABLE_MARKUP_INVALID,
      );
      expect(code(() => parseMarkupPercent('abc'))).toBe(
        BillableError.BILLABLE_MARKUP_INVALID,
      );
      expect(parseMarkupPercent(1000)).toBe(1_000_000);
      expect(parseMarkupPercent('12.5')).toBe(12_500);
    });
  });

  describe('bill entry cost', () => {
    it('is quantity × rate less the discount', () => {
      expect(billEntryCostMilli({ quantity: 2, rate: 50 })).toBe(100_000);
      expect(
        billEntryCostMilli({
          quantity: 2,
          rate: 50,
          discount: 10,
          discountType: 'percentage',
        }),
      ).toBe(90_000);
      expect(
        billEntryCostMilli({
          quantity: 2,
          rate: 50,
          discount: 5,
          discountType: 'amount',
        }),
      ).toBe(95_000);
    });
  });

  describe('billable line -> unbilled charge', () => {
    const lines = [
      {
        index: 1,
        billable: true,
        billableCustomerId: 7,
        description: 'Materials',
        costMilli: 200_000,
        projectId: 3,
      },
      {
        index: 2,
        billable: false,
        billableCustomerId: null,
        description: 'Own use',
        costMilli: 50_000,
      },
      {
        index: 3,
        billable: true,
        billableCustomerId: 8,
        description: null,
        costMilli: 0,
      },
    ];
    it('creates one charge per billable line with a cost on a posted source', () => {
      const out = desiredCharges(
        { type: 'expense', id: 5, posted: true, currencyCode: 'USD' },
        lines,
      );
      expect(out).toEqual([
        {
          sourceType: 'expense',
          sourceId: 5,
          sourceLineIndex: 1,
          customerId: 7,
          projectId: 3,
          description: 'Materials',
          costAmount: 200,
          currencyCode: 'USD',
        },
      ]);
    });
    it('creates nothing for a draft source', () => {
      expect(
        desiredCharges(
          { type: 'bill', id: 5, posted: false, currencyCode: 'USD' },
          lines,
        ),
      ).toEqual([]);
    });
  });

  describe('rebuild plan', () => {
    const want = (i: number, cost: number, customerId = 7) => ({
      sourceType: 'bill' as const,
      sourceId: 1,
      sourceLineIndex: i,
      customerId,
      projectId: null,
      description: `L${i}`,
      costAmount: cost,
      currencyCode: 'USD',
    });
    it('keeps billed rows, upserts unbilled rows and deletes gone ones', () => {
      const existing = [
        { id: 10, ...want(1, 100), status: 'billed' },
        { id: 11, ...want(2, 50), status: 'unbilled' },
        { id: 12, ...want(3, 30), status: 'unbilled' },
        { id: 13, ...want(4, 30), status: 'unbilled' },
      ];
      const plan = planRebuild(existing as any, [
        want(1, 999),
        want(2, 60),
        want(3, 30),
        want(5, 70),
      ]);
      expect(plan.deleteIds).toEqual([13]);
      expect(plan.updates).toEqual([
        { id: 11, patch: expect.objectContaining({ costAmount: 60 }) },
      ]);
      expect(plan.inserts.map((r) => r.sourceLineIndex)).toEqual([5]);
    });
  });

  describe('line validation', () => {
    const customers = new Map([
      [7, { active: true, contactService: 'customer' }],
      [8, { active: false, contactService: 'customer' }],
      [9, { active: true, contactService: 'vendor' }],
    ]);
    const ctx = (over = {}) => ({
      enabled: true,
      customers,
      inventoryItemIds: new Set([42]),
      previouslyBillable: new Set<number>(),
      ...over,
    });
    it('needs an active customer', () => {
      expect(
        code(() =>
          validateBillableLines(
            [{ index: 1, billable: true, billableCustomerId: null }],
            ctx(),
          ),
        ),
      ).toBe(BillableError.BILLABLE_CUSTOMER_REQUIRED);
      for (const id of [8, 9, 99]) {
        expect(
          code(() =>
            validateBillableLines(
              [{ index: 1, billable: true, billableCustomerId: id }],
              ctx(),
            ),
          ),
        ).toBe(BillableError.BILLABLE_CUSTOMER_REQUIRED);
      }
    });
    it('rejects inventory items', () => {
      expect(
        code(() =>
          validateBillableLines(
            [{ index: 1, billable: true, billableCustomerId: 7, itemId: 42 }],
            ctx(),
          ),
        ),
      ).toBe(BillableError.BILLABLE_INVENTORY_ITEM);
    });
    it('rejects a negative line', () => {
      const validate = (costMilli: number, billable = true) =>
        code(() =>
          validateBillableLines(
            [{ index: 1, billable, billableCustomerId: 7, costMilli }],
            ctx(),
          ),
        );
      expect(validate(-10)).toBe(BillableError.BILLABLE_NEGATIVE_LINE);
      expect(validate(0)).toBeNull();
      expect(validate(10)).toBeNull();
      expect(validate(-10, false)).toBeNull();
    });
    it('rejects new billable lines while the feature is off', () => {
      expect(
        code(() =>
          validateBillableLines(
            [{ index: 1, billable: true, billableCustomerId: 7 }],
            ctx({ enabled: false }),
          ),
        ),
      ).toBe(BillableError.BILLABLE_DISABLED);
      // An existing billable line may be kept.
      expect(
        code(() =>
          validateBillableLines(
            [{ index: 1, billable: true, billableCustomerId: 7 }],
            ctx({ enabled: false, previouslyBillable: new Set([1]) }),
          ),
        ),
      ).toBeNull();
    });
    it('passes plain lines', () => {
      expect(
        code(() =>
          validateBillableLines(
            [{ index: 1, billable: false, billableCustomerId: null }],
            ctx({ enabled: false }),
          ),
        ),
      ).toBeNull();
    });
  });

  describe('billed lines are locked', () => {
    const billed = [{ sourceLineIndex: 1, customerId: 7, costAmount: 200 }];
    const line = {
      index: 1,
      billable: true,
      billableCustomerId: 7,
      costMilli: 200_000,
      accountKey: 'a:5',
    };
    const old = [line];
    it('allows a memo-only change', () => {
      expect(billedLineViolation(billed, [{ ...line }], old)).toBeNull();
    });
    it.each([
      ['amount', { costMilli: 210_000 }],
      ['account', { accountKey: 'a:6' }],
      ['customer', { billableCustomerId: 8 }],
      ['billable flag', { billable: false }],
    ])('blocks a %s change', (_l, patch) => {
      expect(billedLineViolation(billed, [{ ...line, ...patch }], old)).toBe(1);
    });
    it('blocks removing the line', () => {
      expect(billedLineViolation(billed, [], old)).toBe(1);
    });
  });

  describe('invoice lines for charges', () => {
    const charges = [
      { id: 1, description: 'Materials', costMilli: 200_000, markup: 20_000 },
      { id: 2, description: null, costMilli: 50_000, markup: 0 },
    ];
    it('one line per charge at cost + markup on the income account', () => {
      const { entries, links } = chargeInvoiceEntries(charges, 2, {
        incomeAccountId: 40,
        markupAccountId: 40,
      });
      expect(entries).toEqual([
        {
          index: 3,
          description: 'Materials',
          quantity: 1,
          rate: 220,
          sellAccountId: 40,
        },
        {
          index: 4,
          description: 'Billable expense',
          quantity: 1,
          rate: 50,
          sellAccountId: 40,
        },
      ]);
      expect(links).toEqual([
        { id: 1, lineIndex: 3, markupLineIndex: null },
        { id: 2, lineIndex: 4, markupLineIndex: null },
      ]);
    });
    it('a second Markup line when the markup account differs', () => {
      const { entries, links } = chargeInvoiceEntries(charges, 0, {
        incomeAccountId: 40,
        markupAccountId: 41,
      });
      expect(entries).toEqual([
        {
          index: 1,
          description: 'Materials',
          quantity: 1,
          rate: 200,
          sellAccountId: 40,
        },
        {
          index: 2,
          description: 'Markup',
          quantity: 1,
          rate: 20,
          sellAccountId: 41,
        },
        {
          index: 3,
          description: 'Billable expense',
          quantity: 1,
          rate: 50,
          sellAccountId: 40,
        },
      ]);
      expect(links[0]).toEqual({ id: 1, lineIndex: 1, markupLineIndex: 2 });
      expect(links[1]).toEqual({ id: 2, lineIndex: 3, markupLineIndex: null });
    });
  });

  describe('re-match on plain invoice edits', () => {
    const linked = [
      {
        id: 1,
        description: 'Materials',
        costAmount: 200,
        invoiceLineIndex: 2,
        invoiceMarkupLineIndex: null,
      },
      {
        id: 2,
        description: 'Fuel',
        costAmount: 50,
        invoiceLineIndex: 3,
        invoiceMarkupLineIndex: 4,
      },
    ];
    it('keeps matching lines and re-computes markup from the line amount', () => {
      const out = rematchCharges(linked, [
        { index: 1, description: 'Labour', quantity: 1, rate: 10 },
        { index: 2, description: 'Materials', quantity: 1, rate: 230 },
        { index: 3, description: 'Fuel', quantity: 1, rate: 50 },
        { index: 4, description: 'Markup', quantity: 1, rate: 5 },
      ]);
      expect(out.release).toEqual([]);
      expect(out.keep).toEqual([
        { id: 1, markupAmount: 30, lineIndex: 2, markupLineIndex: null },
        { id: 2, markupAmount: 5, lineIndex: 3, markupLineIndex: 4 },
      ]);
    });
    it('releases a charge only when its cost line is gone', () => {
      const out = rematchCharges(linked, [
        { index: 2, description: 'Something else', quantity: 1, rate: 230 },
        { index: 3, description: 'Fuel', quantity: 1, rate: 50 },
      ]);
      expect(out.release).toEqual([1]);
      expect(out.keep).toEqual([
        { id: 2, markupAmount: 0, lineIndex: 3, markupLineIndex: null },
      ]);
    });
    it('follows a line whose index shifted after an earlier line was deleted', () => {
      const two = [
        {
          id: 7,
          description: 'Tiles',
          costAmount: 40,
          invoiceLineIndex: 2,
          invoiceMarkupLineIndex: null,
        },
      ];
      // The web renumbers lines 1..n, so line 2 is now line 1.
      const out = rematchCharges(two, [
        { index: 1, description: 'Tiles', quantity: 1, rate: 44 },
      ]);
      expect(out.release).toEqual([]);
      expect(out.keep).toEqual([
        { id: 7, markupAmount: 4, lineIndex: 1, markupLineIndex: null },
      ]);
    });
    it('matches one line per charge and prefers the stored index', () => {
      const same = [
        { id: 1, description: 'Fuel', costAmount: 10, invoiceLineIndex: 2 },
        { id: 2, description: 'Fuel', costAmount: 20, invoiceLineIndex: 1 },
      ];
      const out = rematchCharges(same, [
        { index: 1, description: 'Fuel', quantity: 1, rate: 22 },
        { index: 2, description: 'Fuel', quantity: 1, rate: 11 },
      ]);
      expect(out.keep).toEqual([
        { id: 1, markupAmount: 1, lineIndex: 2, markupLineIndex: null },
        { id: 2, markupAmount: 2, lineIndex: 1, markupLineIndex: null },
      ]);
      const one = rematchCharges(same, [
        { index: 1, description: 'Fuel', quantity: 1, rate: 22 },
      ]);
      expect(one.keep.map((k) => k.id)).toEqual([2]);
      expect(one.release).toEqual([1]);
    });
    it('checks the sell account and ignores zero or negative lines', () => {
      const one = [
        { id: 3, description: 'Fuel', costAmount: 10, invoiceLineIndex: 1 },
      ];
      const accounts = () => ({ costAccountId: 500, markupAccountId: 501 });
      const wrongAccount = rematchCharges(
        one,
        [
          {
            index: 1,
            description: 'Fuel',
            quantity: 1,
            rate: 10,
            sellAccountId: 9,
          },
        ],
        accounts,
      );
      expect(wrongAccount.release).toEqual([3]);
      const negative = rematchCharges(
        one,
        [
          {
            index: 1,
            description: 'Fuel',
            quantity: 1,
            rate: -10,
            sellAccountId: 500,
          },
          {
            index: 2,
            description: 'Fuel',
            quantity: 1,
            rate: 12,
            sellAccountId: 500,
          },
        ],
        accounts,
      );
      expect(negative.keep).toEqual([
        { id: 3, markupAmount: 2, lineIndex: 2, markupLineIndex: null },
      ]);
    });
    it('uses the line discount in the amount', () => {
      const one = [
        { id: 4, description: 'Fuel', costAmount: 90, invoiceLineIndex: 1 },
      ];
      const out = rematchCharges(one, [
        {
          index: 1,
          description: 'Fuel',
          quantity: 1,
          rate: 100,
          discount: 10,
          discountType: 'percentage',
        },
      ]);
      expect(out.keep[0].markupAmount).toBe(0);
    });
    it('separate markup line: follows it when shifted, keeps the charge when it is removed or changed', () => {
      const split = [
        {
          id: 5,
          description: 'Paint',
          costAmount: 200,
          invoiceLineIndex: 3,
          invoiceMarkupLineIndex: 4,
        },
      ];
      const accounts = () => ({ costAccountId: 500, markupAccountId: 501 });
      const shifted = rematchCharges(
        split,
        [
          {
            index: 1,
            description: 'Paint',
            quantity: 1,
            rate: 200,
            sellAccountId: 500,
          },
          {
            index: 2,
            description: 'Markup',
            quantity: 1,
            rate: 20,
            sellAccountId: 501,
          },
        ],
        accounts,
      );
      expect(shifted.keep).toEqual([
        { id: 5, markupAmount: 20, lineIndex: 1, markupLineIndex: 2 },
      ]);
      const removed = rematchCharges(
        split,
        [
          {
            index: 3,
            description: 'Paint',
            quantity: 1,
            rate: 200,
            sellAccountId: 500,
          },
        ],
        accounts,
      );
      expect(removed.release).toEqual([]);
      expect(removed.keep).toEqual([
        { id: 5, markupAmount: 0, lineIndex: 3, markupLineIndex: null },
      ]);
      const changed = rematchCharges(
        split,
        [
          {
            index: 3,
            description: 'Paint',
            quantity: 1,
            rate: 200,
            sellAccountId: 500,
          },
          {
            index: 4,
            description: 'Markup',
            quantity: 1,
            rate: 35,
            sellAccountId: 501,
          },
        ],
        accounts,
      );
      expect(changed.keep).toEqual([
        { id: 5, markupAmount: 35, lineIndex: 3, markupLineIndex: 4 },
      ]);
      const costGone = rematchCharges(
        split,
        [
          {
            index: 4,
            description: 'Markup',
            quantity: 1,
            rate: 20,
            sellAccountId: 501,
          },
        ],
        accounts,
      );
      expect(costGone.release).toEqual([5]);
    });
  });
});

describe('keepItemlessLineAccounts (client omits the line account on edit)', () => {
  const saved = [
    { id: 1, index: 1, itemId: 9, description: 'Labor', sellAccountId: 400 },
    {
      id: 2,
      index: 2,
      itemId: null,
      description: 'Materials',
      sellAccountId: 500,
    },
    {
      id: 3,
      index: 3,
      itemId: null,
      description: 'Markup',
      sellAccountId: 600,
    },
  ];

  it('fills item-less lines from the saved line with the same description', () => {
    const out = keepItemlessLineAccounts(
      [
        { index: 1, itemId: 9, description: 'Labor' },
        { index: 2, itemId: null, description: 'Materials' },
        { index: 3, itemId: null, description: 'Markup' },
      ],
      saved,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([undefined, 500, 600]);
  });

  it('follows the line when the web renumbers it, and by entry id when given', () => {
    const out = keepItemlessLineAccounts(
      [
        { index: 1, description: 'Markup' },
        { id: 2, index: 2, description: 'Materials (site 2)' },
      ],
      saved,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([600, 500]);
  });

  it('keeps an account the client sent, and leaves unknown or product lines alone', () => {
    const out = keepItemlessLineAccounts(
      [
        { index: 1, description: 'Materials', sellAccountId: 700 },
        { index: 2, description: 'Something new' },
        { index: 3, itemId: 9, description: 'Markup' },
      ],
      saved,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([
      700,
      undefined,
      undefined,
    ]);
  });

  it('uses each saved line once', () => {
    const out = keepItemlessLineAccounts(
      [
        { index: 1, description: 'Materials' },
        { index: 2, description: 'Materials' },
      ],
      saved,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([500, undefined]);
  });

  it('keeps two same-description lines in order when a product line inserted above shifts their indexes', () => {
    const twoMarkups = [
      {
        id: 1,
        index: 1,
        itemId: null,
        description: 'Markup',
        sellAccountId: 601,
      },
      {
        id: 2,
        index: 2,
        itemId: null,
        description: 'Markup',
        sellAccountId: 602,
      },
    ];
    const out = keepItemlessLineAccounts(
      [
        { index: 1, itemId: 9, description: 'Labor' },
        { index: 2, description: 'Markup' },
        { index: 3, description: 'Markup' },
      ],
      twoMarkups,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([undefined, 601, 602]);
  });

  it('does not let an id-less earlier line take the saved line a later line has the id of', () => {
    const twoMarkups = [
      {
        id: 1,
        index: 1,
        itemId: null,
        description: 'Markup',
        sellAccountId: 601,
      },
      {
        id: 2,
        index: 2,
        itemId: null,
        description: 'Markup',
        sellAccountId: 602,
      },
    ];
    const out = keepItemlessLineAccounts(
      [
        { index: 1, description: 'Markup' },
        { id: 1, index: 2, description: 'Markup' },
      ],
      twoMarkups,
    );
    expect(out.map((e: any) => e.sellAccountId)).toEqual([602, 601]);
  });
});
