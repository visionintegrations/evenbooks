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
  linesCarryIds,
  foreignEntryIds,
  duplicateEntryIds,
  receiptCounts,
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

  const itemReceipt = (over: Record<string, unknown> = {}) => ({
    id: 1,
    purchaseOrderLineId: 11,
    documentLineIndex: 1,
    documentEntryId: 101,
    documentItemId: 7,
    documentAccountId: null,
    quantityMilli: 2_000,
    amountMilli: 10_000,
    ...over,
  });
  const itemLine = (over: Record<string, unknown> = {}) => ({
    index: 1,
    entryId: 101 as number | null,
    itemId: 7 as number | null,
    accountId: 60 as number | null,
    quantityMilli: 2_000,
    amountMilli: 10_000,
    ...over,
  });

  it('with entry ids, a receipt follows its entry to new figures', () => {
    // (B) line 1 item 7 qty 2 received; line 2 item 7 qty 2 not received; line 1 goes to qty 3.
    const out = rematchReceipts(
      'bill',
      [itemReceipt()],
      [
        itemLine({ quantityMilli: 3_000, amountMilli: 15_000 }),
        itemLine({ index: 2, entryId: 102 }),
      ],
      true,
    );
    expect(out.remove).toEqual([]);
    expect(out.keep).toEqual([
      {
        id: 1,
        quantityMilli: 3_000,
        amountMilli: 15_000,
        documentLineIndex: 1,
        documentEntryId: 101,
      },
    ]);
  });

  it('with entry ids, a deleted received line drops its receipt', () => {
    // (A) line 1 item 7 qty 2 received; line 2 item 7 qty 9 not received; line 1 deleted.
    const out = rematchReceipts(
      'bill',
      [itemReceipt()],
      [
        itemLine({
          index: 1,
          entryId: 102,
          quantityMilli: 9_000,
          amountMilli: 45_000,
        }),
      ],
      true,
    );
    expect(out.keep).toEqual([]);
    expect(out.remove).toEqual([1]);
    // Same when the deleted line had a twin with the same figures: never moves by id.
    const twin = rematchReceipts(
      'bill',
      [itemReceipt()],
      [itemLine({ entryId: 102 })],
      true,
    );
    expect(twin.remove).toEqual([1]);
  });

  it('with entry ids, a changed item or account drops the receipt', () => {
    const item = rematchReceipts(
      'bill',
      [itemReceipt()],
      [itemLine({ itemId: 8 })],
      true,
    );
    expect(item.remove).toEqual([1]);
    const category = rematchReceipts(
      'expense',
      [
        itemReceipt({
          documentItemId: null,
          documentAccountId: 50,
          quantityMilli: 0,
        }),
      ],
      [itemLine({ itemId: null, accountId: 51 })],
      true,
    );
    expect(category.remove).toEqual([1]);
  });

  it('with entry ids, receipts follow reordered entries; legacy rows fall back', () => {
    const receipts = [
      itemReceipt(),
      itemReceipt({
        id: 2,
        purchaseOrderLineId: 12,
        documentLineIndex: 2,
        documentEntryId: null,
        documentItemId: null,
        documentAccountId: 50,
        quantityMilli: 0,
        amountMilli: 30_000,
      }),
    ];
    const out = rematchReceipts(
      'bill',
      receipts,
      [
        itemLine({
          index: 1,
          entryId: 102,
          itemId: null,
          accountId: 50,
          quantityMilli: 1_000,
          amountMilli: 30_000,
        }),
        itemLine({ index: 2 }),
      ],
      true,
    );
    expect(out.remove).toEqual([]);
    expect(out.keep).toEqual([
      {
        id: 1,
        quantityMilli: 2_000,
        amountMilli: 10_000,
        documentLineIndex: 2,
        documentEntryId: 101,
      },
      {
        id: 2,
        quantityMilli: 0,
        amountMilli: 30_000,
        documentLineIndex: 1,
        documentEntryId: 102,
      },
    ]);
  });

  it('without ids, a deleted received line drops its receipt (A)', () => {
    // Line 2 (qty 9, never received) must not inherit the qty 2 receipt.
    const out = rematchReceipts(
      'bill',
      [itemReceipt()],
      [itemLine({ entryId: 201, quantityMilli: 9_000, amountMilli: 45_000 })],
    );
    expect(out.keep).toEqual([]);
    expect(out.remove).toEqual([1]);
  });

  it('without ids, a changed received line keeps the receipt only on an identical line (B)', () => {
    // Line 1 goes from qty 2 to 3; line 2 is the identical qty 2 line: the receipt stays on the
    // qty 2 figures (now line 2), so the PO's received quantity does not change.
    const out = rematchReceipts(
      'bill',
      [itemReceipt()],
      [
        itemLine({ entryId: 201, quantityMilli: 3_000, amountMilli: 15_000 }),
        itemLine({ index: 2, entryId: 202 }),
      ],
    );
    expect(out.keep).toEqual([
      {
        id: 1,
        quantityMilli: 2_000,
        amountMilli: 10_000,
        documentLineIndex: 2,
        documentEntryId: 202,
      },
    ]);
    // With no identical line the receipt is removed (never re-pointed to other figures).
    const alone = rematchReceipts(
      'bill',
      [itemReceipt()],
      [itemLine({ entryId: 201, quantityMilli: 3_000, amountMilli: 15_000 })],
    );
    expect(alone.remove).toEqual([1]);
  });

  it('without ids, receipts follow reordered and renumbered identical lines', () => {
    const receipts = [
      itemReceipt({
        documentEntryId: null,
        quantityMilli: 6_000,
        amountMilli: 30_000,
      }),
      itemReceipt({
        id: 2,
        purchaseOrderLineId: 12,
        documentLineIndex: 2,
        documentEntryId: null,
        documentItemId: null,
        documentAccountId: 50,
        quantityMilli: 0,
        amountMilli: 30_000,
      }),
    ];
    const freight = itemLine({
      index: 1,
      entryId: null,
      itemId: null,
      accountId: 50,
      quantityMilli: 1_000,
      amountMilli: 30_000,
    });
    const widget = itemLine({
      index: 2,
      entryId: null,
      quantityMilli: 6_000,
      amountMilli: 30_000,
    });
    const out = rematchReceipts('bill', receipts, [freight, widget]);
    expect(out.remove).toEqual([]);
    expect(out.keep.map((k) => [k.id, k.documentLineIndex])).toEqual([
      [1, 2],
      [2, 1],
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
    // Different figures or a different item: removed.
    const dropped = rematchReceipts('bill', receipts, [
      { ...widget, itemId: 8 },
      { ...freight, amountMilli: 29_000 },
    ]);
    expect(dropped.remove).toEqual([1, 2]);
  });

  it('flags entry ids that are not lines of the document', () => {
    expect(linesCarryIds([{ itemId: 1 }, { id: 0 }])).toBe(false);
    expect(linesCarryIds([{ itemId: 1 }, { id: 5 }])).toBe(true);
    expect(
      foreignEntryIds([{ id: 5 }, { id: 9 }, { itemId: 1 }], [5, 6]),
    ).toEqual([9]);
    expect(foreignEntryIds([{ id: '6' }], ['6'])).toEqual([]);
  });

  it('flags an entry id named twice in one edit (would post an unbalanced journal)', () => {
    expect(
      duplicateEntryIds([
        { id: 101, quantity: 2 },
        { id: '101', quantity: 3 },
        { id: 7 },
      ]),
    ).toEqual([101]);
    // Rows without an id (new lines) are never duplicates.
    expect(
      duplicateEntryIds([{ itemId: 1 }, { itemId: 1 }, { id: 0 }, { id: 0 }]),
    ).toEqual([]);
    expect(duplicateEntryIds(undefined)).toEqual([]);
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

  it('counts expenses always and bills only once open (drafts receive nothing)', () => {
    const open = new Set([7]);
    expect(
      receiptCounts({ documentType: 'expense', documentId: 3 }, open),
    ).toBe(true);
    expect(receiptCounts({ documentType: 'bill', documentId: 7 }, open)).toBe(
      true,
    );
    expect(receiptCounts({ documentType: 'bill', documentId: 8 }, open)).toBe(
      false,
    );
  });
});
