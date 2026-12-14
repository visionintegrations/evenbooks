import {
  PoError,
  PoForReceipt,
  PoLineForReceipt,
  ReceiveContext,
  lineAmountMilli,
  lineRemainingMilli,
  normalisePoLines,
  planReceipts,
  poStatus,
  poTotalMilli,
  rematchReceipts,
  sumReceipts,
  validateLockedReceipts,
  validatePoEdit,
} from './PurchaseOrders.utils';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType ?? e.type ?? e.message;
  }
  return 'no error';
};

const refs = {
  accountIds: new Set([50, 51]),
  itemIds: new Set([7, 8]),
  customerIds: new Set([3]),
};

describe('M7-3c purchase order utils', () => {
  it('rounds quantity × rate to the cent in thousandths', () => {
    expect(lineAmountMilli(10_000, 5_000)).toBe(50_000);
    expect(lineAmountMilli(3_000, 3_335)).toBe(10_010); // 10.005 → 10.01
    expect(lineAmountMilli(1_500, 1_001)).toBe(1_500); // 1.5015 → 1.50
  });

  it('normalises category and item lines and totals them (worked example = 80.00)', () => {
    const lines = normalisePoLines(
      [
        { lineType: 'item', itemId: 7, quantity: 10, rate: 5 },
        {
          lineType: 'category',
          accountId: 50,
          amount: 30,
          description: 'Freight',
        },
      ],
      refs,
    );
    expect(lines[0]).toMatchObject({
      index: 1,
      quantityMilli: 10_000,
      amountMilli: 50_000,
    });
    expect(lines[1]).toMatchObject({
      index: 2,
      quantityMilli: 1_000,
      rateMilli: 30_000,
    });
    expect(poTotalMilli(lines)).toBe(80_000);
  });

  it('rejects empty and invalid lines', () => {
    expect(code(() => normalisePoLines([], refs))).toBe(
      PoError.PO_LINES_REQUIRED,
    );
    expect(
      code(() =>
        normalisePoLines(
          [{ lineType: 'category', accountId: 99, amount: 1 }],
          refs,
        ),
      ),
    ).toBe(PoError.PO_LINE_INVALID);
    expect(
      code(() =>
        normalisePoLines(
          [{ lineType: 'item', itemId: 7, quantity: 0, rate: 1 }],
          refs,
        ),
      ),
    ).toBe(PoError.PO_LINE_INVALID);
    expect(
      code(() =>
        normalisePoLines(
          [{ lineType: 'category', accountId: 50, amount: 5, billable: true }],
          refs,
        ),
      ),
    ).toBe(PoError.PO_LINE_INVALID);
  });

  it('closes a PO when every line is received or closed, or by hand', () => {
    const item = {
      lineType: 'item' as const,
      quantityMilli: 10_000,
      amountMilli: 50_000,
      receivedQuantityMilli: 6_000,
      receivedAmountMilli: 30_000,
      closed: false,
    };
    const cat = {
      lineType: 'category' as const,
      quantityMilli: 1_000,
      amountMilli: 30_000,
      receivedQuantityMilli: 0,
      receivedAmountMilli: 30_000,
      closed: false,
    };
    expect(poStatus(false, [item, cat])).toBe('open');
    expect(
      poStatus(false, [{ ...item, receivedQuantityMilli: 10_000 }, cat]),
    ).toBe('closed');
    expect(
      poStatus(false, [{ ...item, receivedQuantityMilli: 14_000 }, cat]),
    ).toBe('closed');
    expect(poStatus(false, [{ ...item, closed: true }, cat])).toBe('closed');
    expect(poStatus(true, [item, cat])).toBe('closed');
    expect(lineRemainingMilli(item)).toBe(4_000);
  });

  it('protects received lines on edit', () => {
    const existing = [
      {
        id: 1,
        lineType: 'item' as const,
        itemId: 7,
        accountId: null,
        quantityMilli: 10_000,
        amountMilli: 50_000,
        receivedQuantityMilli: 6_000,
        receivedAmountMilli: 30_000,
        closed: false,
        hasReceipts: true,
      },
      {
        id: 2,
        lineType: 'category' as const,
        itemId: null,
        accountId: 50,
        quantityMilli: 1_000,
        amountMilli: 30_000,
        receivedQuantityMilli: 0,
        receivedAmountMilli: 0,
        closed: false,
        hasReceipts: false,
      },
    ];
    const next = (over: object[]) => normalisePoLines(over as any, refs);
    expect(
      code(() =>
        validatePoEdit(
          existing,
          next([{ id: 1, lineType: 'item', itemId: 7, quantity: 5, rate: 5 }]),
        ),
      ),
    ).toBe(PoError.PO_LINE_BELOW_RECEIVED);
    expect(
      code(() =>
        validatePoEdit(
          existing,
          next([{ id: 2, lineType: 'category', accountId: 50, amount: 1 }]),
        ),
      ),
    ).toBe(PoError.PO_LINE_BELOW_RECEIVED);
    expect(
      code(() =>
        validatePoEdit(
          existing,
          next([{ id: 1, lineType: 'item', itemId: 8, quantity: 10, rate: 5 }]),
        ),
      ),
    ).toBe(PoError.PO_LINE_INVALID);
    expect(
      code(() =>
        validatePoEdit(
          existing,
          next([{ id: 1, lineType: 'item', itemId: 7, quantity: 6, rate: 4 }]),
        ),
      ),
    ).toBe('no error');
    expect(
      code(() =>
        validatePoEdit(
          existing,
          next([{ id: 9, lineType: 'item', itemId: 7, quantity: 6, rate: 4 }]),
        ),
      ),
    ).toBe(PoError.PO_LINE_NOT_FOUND);
  });

  describe('planReceipts', () => {
    const pos = new Map<number, PoForReceipt>([
      [1, { id: 1, vendorId: 20, currencyCode: 'USD', status: 'open' }],
    ]);
    const base = {
      purchaseOrderId: 1,
      description: null,
      billable: false,
      billableCustomerId: null,
      trackingCategories: [],
      closed: false,
      receivedQuantityMilli: 0,
      receivedAmountMilli: 0,
    };
    const lines = new Map<number, PoLineForReceipt>([
      [
        11,
        {
          ...base,
          id: 11,
          lineType: 'item',
          itemId: 7,
          accountId: null,
          quantityMilli: 10_000,
          rateMilli: 5_000,
          amountMilli: 50_000,
        },
      ],
      [
        12,
        {
          ...base,
          id: 12,
          lineType: 'category',
          itemId: null,
          accountId: 50,
          quantityMilli: 1_000,
          rateMilli: 30_000,
          amountMilli: 30_000,
          billable: true,
          billableCustomerId: 3,
          trackingCategories: [{ categoryId: 1, optionId: 2 }],
        },
      ],
    ]);
    const ctx = (over: Partial<ReceiveContext> = {}): ReceiveContext => ({
      documentType: 'bill',
      vendorId: 20,
      currencyCode: 'USD',
      inventoryItemIds: new Set([7]),
      itemCostAccounts: new Map([[7, 60]]),
      itemNames: new Map([[7, 'Widget']]),
      accountNames: new Map([[50, 'Freight']]),
      ...over,
    });

    it('builds bill entries after the existing lines and copies billable + tracking', () => {
      const out = planReceipts(
        [{ purchaseOrderLineId: 11, quantity: 6 }, { purchaseOrderLineId: 12 }],
        pos,
        lines,
        ctx(),
        2,
      );
      expect(out[0].row).toMatchObject({
        index: 3,
        itemId: 7,
        quantity: 6,
        rate: 5,
        description: 'Widget',
      });
      expect(out[0].receipt).toMatchObject({
        documentLineIndex: 3,
        quantityMilli: 6_000,
        amountMilli: 30_000,
        documentItemId: 7,
      });
      expect(out[1].row).toMatchObject({
        index: 4,
        costAccountId: 50,
        quantity: 1,
        rate: 30,
        description: 'Freight',
        billable: true,
        billableCustomerId: 3,
        trackingCategories: [{ categoryId: 1, optionId: 2 }],
      });
      expect(out[1].receipt).toMatchObject({
        amountMilli: 30_000,
        documentAccountId: 50,
      });
    });

    it('turns non-inventory item lines into category lines on an expense; inventory needs a bill', () => {
      expect(
        code(() =>
          planReceipts(
            [{ purchaseOrderLineId: 11 }],
            pos,
            lines,
            ctx({ documentType: 'expense' }),
            0,
          ),
        ),
      ).toBe(PoError.PO_ITEM_NEEDS_BILL);
      const out = planReceipts(
        [{ purchaseOrderLineId: 11, quantity: 2 }],
        pos,
        lines,
        ctx({ documentType: 'expense', inventoryItemIds: new Set() }),
        0,
      );
      expect(out[0].row).toMatchObject({
        index: 1,
        expenseAccountId: 60,
        amount: 10,
      });
      expect(out[0].receipt).toMatchObject({
        quantityMilli: 2_000,
        amountMilli: 10_000,
        documentAccountId: 60,
      });
    });

    it('rejects another vendor, another currency, closed POs and done lines', () => {
      expect(
        code(() =>
          planReceipts(
            [{ purchaseOrderLineId: 11 }],
            pos,
            lines,
            ctx({ vendorId: 21 }),
            0,
          ),
        ),
      ).toBe(PoError.PO_VENDOR_MISMATCH);
      expect(
        code(() =>
          planReceipts(
            [{ purchaseOrderLineId: 11 }],
            pos,
            lines,
            ctx({ currencyCode: 'EUR' }),
            0,
          ),
        ),
      ).toBe(PoError.PO_CURRENCY_MISMATCH);
      expect(
        code(() =>
          planReceipts([{ purchaseOrderLineId: 99 }], pos, lines, ctx(), 0),
        ),
      ).toBe(PoError.PO_LINE_NOT_FOUND);
      const closedPos = new Map([
        [1, { ...pos.get(1)!, status: 'closed' as const }],
      ]);
      expect(
        code(() =>
          planReceipts(
            [{ purchaseOrderLineId: 11 }],
            closedPos,
            lines,
            ctx(),
            0,
          ),
        ),
      ).toBe(PoError.PO_CLOSED);
      const done = new Map(lines);
      done.set(11, { ...lines.get(11)!, receivedQuantityMilli: 10_000 });
      expect(
        code(() =>
          planReceipts([{ purchaseOrderLineId: 11 }], pos, done, ctx(), 0),
        ),
      ).toBe(PoError.PO_LINE_CLOSED);
      expect(
        code(() =>
          planReceipts(
            [{ purchaseOrderLineId: 11 }, { purchaseOrderLineId: 11 }],
            pos,
            lines,
            ctx(),
            0,
          ),
        ),
      ).toBe(PoError.PO_LINE_INVALID);
    });

    it('re-checks under the lock: manual closes and changed lines fail, auto-receipt does not', () => {
      const planned = planReceipts(
        [{ purchaseOrderLineId: 11, quantity: 4 }],
        pos,
        lines,
        ctx(),
        0,
      ).map((p) => p.receipt);
      const locked = (over: object = {}, lineOver: object = {}) =>
        code(() =>
          validateLockedReceipts(
            planned,
            new Map([
              [1, { id: 1, vendorId: 20, closedManuallyAt: null, ...over }],
            ]),
            new Map([
              [
                11,
                {
                  id: 11,
                  purchaseOrderId: 1,
                  itemId: 7,
                  accountId: null,
                  closed: false,
                  ...lineOver,
                },
              ],
            ]),
            20,
          ),
        );
      expect(locked()).toBe('no error');
      expect(locked({ closedManuallyAt: new Date() })).toBe(PoError.PO_CLOSED);
      expect(locked({}, { closed: true })).toBe(PoError.PO_LINE_CLOSED);
      expect(locked({}, { itemId: 8 })).toBe(PoError.PO_CHANGED);
      expect(locked({ vendorId: 21 })).toBe(PoError.PO_VENDOR_MISMATCH);
    });
  });

  it('re-matches receipts by index plus item/account and removes the rest', () => {
    const receipts = [
      {
        id: 1,
        purchaseOrderLineId: 11,
        documentLineIndex: 1,
        documentItemId: 7,
        documentAccountId: null,
        quantityMilli: 6_000,
        amountMilli: 30_000,
      },
      {
        id: 2,
        purchaseOrderLineId: 12,
        documentLineIndex: 2,
        documentItemId: null,
        documentAccountId: 50,
        quantityMilli: 0,
        amountMilli: 30_000,
      },
    ];
    const kept = rematchReceipts('bill', receipts, [
      {
        index: 1,
        itemId: 7,
        accountId: 60,
        quantityMilli: 5_000,
        amountMilli: 27_500,
      },
      {
        index: 2,
        itemId: null,
        accountId: 50,
        quantityMilli: 1_000,
        amountMilli: 30_000,
      },
    ]);
    expect(kept.remove).toEqual([]);
    expect(kept.keep[0]).toEqual({
      id: 1,
      quantityMilli: 5_000,
      amountMilli: 27_500,
      documentLineIndex: 1,
    });
    const dropped = rematchReceipts('bill', receipts, [
      {
        index: 1,
        itemId: 8,
        accountId: null,
        quantityMilli: 6_000,
        amountMilli: 30_000,
      },
    ]);
    expect(dropped.remove).toEqual([1, 2]);
  });

  it('re-matches receipts after lines are reordered and renumbered', () => {
    const receipts = [
      {
        id: 1,
        purchaseOrderLineId: 11,
        documentLineIndex: 1,
        documentItemId: 7,
        documentAccountId: null,
        quantityMilli: 6_000,
        amountMilli: 30_000,
      },
      {
        id: 2,
        purchaseOrderLineId: 12,
        documentLineIndex: 2,
        documentItemId: null,
        documentAccountId: 50,
        quantityMilli: 0,
        amountMilli: 30_000,
      },
    ];
    const freight = {
      index: 1,
      itemId: null,
      accountId: 50,
      quantityMilli: 1_000,
      amountMilli: 30_000,
    };
    const widget = {
      index: 2,
      itemId: 7,
      accountId: 60,
      quantityMilli: 6_000,
      amountMilli: 30_000,
    };
    const out = rematchReceipts('bill', receipts, [freight, widget]);
    expect(out.remove).toEqual([]);
    expect(out.keep).toEqual([
      {
        id: 1,
        quantityMilli: 6_000,
        amountMilli: 30_000,
        documentLineIndex: 2,
      },
      { id: 2, quantityMilli: 0, amountMilli: 30_000, documentLineIndex: 1 },
    ]);
    // A deleted unrelated line above shifts the received ones up.
    const below = receipts.map((r) => ({
      ...r,
      documentLineIndex: r.documentLineIndex + 1,
    }));
    const shifted = rematchReceipts('bill', below, [
      { ...widget, index: 1 },
      { ...freight, index: 2 },
    ]);
    expect(shifted.remove).toEqual([]);
    expect(shifted.keep.map((k) => k.documentLineIndex)).toEqual([1, 2]);
  });

  it('prefers the line with the same figures when an item repeats', () => {
    const receipt = {
      id: 1,
      purchaseOrderLineId: 11,
      documentLineIndex: 1,
      documentItemId: 7,
      documentAccountId: null,
      quantityMilli: 2_000,
      amountMilli: 10_000,
    };
    const out = rematchReceipts(
      'bill',
      [receipt],
      [
        {
          index: 1,
          itemId: 7,
          accountId: 60,
          quantityMilli: 9_000,
          amountMilli: 45_000,
        },
        {
          index: 2,
          itemId: 7,
          accountId: 60,
          quantityMilli: 2_000,
          amountMilli: 10_000,
        },
      ],
    );
    expect(out.keep).toEqual([
      {
        id: 1,
        quantityMilli: 2_000,
        amountMilli: 10_000,
        documentLineIndex: 2,
      },
    ]);
  });

  it('sums receipts per line', () => {
    const sums = sumReceipts([
      { purchaseOrderLineId: 11, quantity: 4, amount: 20 },
      { purchaseOrderLineId: 11, quantity: 4, amount: 20 },
      { purchaseOrderLineId: 12, quantity: 0, amount: 30 },
    ]);
    expect(sums.get(11)).toEqual({ quantityMilli: 8_000, amountMilli: 40_000 });
    expect(sums.get(12)).toEqual({ quantityMilli: 0, amountMilli: 30_000 });
  });
});
