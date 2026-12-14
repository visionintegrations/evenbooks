import {
  delayedInvoiceEntries,
  delayedListWhere,
  entriesTotalMilli,
  ItemInfo,
  linesTotal,
  normaliseDelayedLines,
  unmatchedDelayedDocs,
  validateDelayedForInvoice,
} from './DelayedTransactions.utils';

const items = new Map<number, ItemInfo>([
  [1, { id: 1, type: 'service', sellable: true }],
  [2, { id: 2, type: 'inventory', sellable: true }],
  [3, { id: 3, type: 'service', sellable: false }],
]);

const errType = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('normaliseDelayedLines', () => {
  it('computes amounts at 3 dp and indexes lines', () => {
    const lines = normaliseDelayedLines(
      'charge',
      [
        { itemId: 1, quantity: 2, rate: 50 },
        { itemId: 1, description: 'Fuel', quantity: 1.5, rate: 33.333 },
      ],
      items,
    );
    expect(lines.map((l) => [l.index, l.amount])).toEqual([
      [1, 100],
      [2, 50],
    ]);
    expect(linesTotal(lines)).toBe(150);
  });

  it('rejects empty, zero/negative, item-less, unknown or non-sellable items', () => {
    expect(errType(() => normaliseDelayedLines('charge', [], items))).toBe(
      'DELAYED_LINES_REQUIRED',
    );
    for (const bad of [
      { itemId: 1, quantity: 0, rate: 5 },
      { itemId: 1, quantity: 1, rate: -5 },
      { description: 'No item', quantity: 1, rate: 5 },
      { itemId: 99, quantity: 1, rate: 5 },
      { itemId: 3, quantity: 1, rate: 5 },
    ]) {
      expect(errType(() => normaliseDelayedLines('charge', [bad], items))).toBe(
        'DELAYED_LINE_INVALID',
      );
    }
  });

  it('allows inventory items on charges but not on credits', () => {
    expect(
      normaliseDelayedLines(
        'charge',
        [{ itemId: 2, quantity: 1, rate: 9 }],
        items,
      ),
    ).toHaveLength(1);
    expect(
      errType(() =>
        normaliseDelayedLines(
          'credit',
          [{ itemId: 2, quantity: 1, rate: 9 }],
          items,
        ),
      ),
    ).toBe('DELAYED_CREDIT_INVENTORY_ITEM');
  });
});

describe('delayedInvoiceEntries', () => {
  it('appends charge lines positive and credit lines negative after the start index', () => {
    const entries = delayedInvoiceEntries(
      [
        {
          id: 1,
          type: 'charge',
          customerId: 5,
          status: 'open',
          lines: [
            { index: 2, description: 'B', quantity: 1, rate: 10 },
            { index: 1, itemId: 1, quantity: 2, rate: 50 },
          ],
        },
        {
          id: 2,
          type: 'credit',
          customerId: 5,
          status: 'open',
          lines: [{ index: 1, itemId: 1, quantity: 1, rate: 30 }],
        },
      ],
      1,
    );
    expect(entries).toEqual([
      { index: 2, itemId: 1, quantity: 2, rate: 50 },
      { index: 3, description: 'B', quantity: 1, rate: 10 },
      { index: 4, itemId: 1, quantity: 1, rate: -30 },
    ]);
    // 200 own line + 100 + 10 - 30
    expect(
      entriesTotalMilli([{ quantity: 1, rate: 200 }, ...entries]) / 1000,
    ).toBe(280);
  });
});

describe('validateDelayedForInvoice', () => {
  const doc = (over: object) => ({
    id: 1,
    type: 'charge',
    customerId: 5,
    status: 'open',
    ...over,
  });
  it('passes open docs of the same customer', () => {
    expect(() => validateDelayedForInvoice([doc({})], [1], 5)).not.toThrow();
  });
  it('rejects duplicates, unknown, other customer, closed', () => {
    expect(errType(() => validateDelayedForInvoice([doc({})], [1, 1], 5))).toBe(
      'DELAYED_TRANSACTION_DUPLICATE',
    );
    expect(errType(() => validateDelayedForInvoice([], [1], 5))).toBe(
      'DELAYED_TRANSACTION_NOT_FOUND',
    );
    expect(errType(() => validateDelayedForInvoice([doc({})], [1], 6))).toBe(
      'DELAYED_TRANSACTION_CUSTOMER_MISMATCH',
    );
    expect(
      errType(() =>
        validateDelayedForInvoice(
          [doc({ status: 'closed', invoiceId: 9 })],
          [1],
          5,
          7,
        ),
      ),
    ).toBe('DELAYED_TRANSACTION_NOT_OPEN');
    expect(
      errType(() =>
        validateDelayedForInvoice(
          [doc({ status: 'closed', invoiceId: 7 })],
          [1],
          5,
          7,
        ),
      ),
    ).toBe('DELAYED_TRANSACTION_DUPLICATE');
  });
});

describe('unmatchedDelayedDocs', () => {
  const charge = {
    id: 1,
    type: 'charge',
    customerId: 5,
    status: 'closed',
    lines: [{ itemId: 1, quantity: 2, rate: 50 }],
  };
  const credit = {
    id: 2,
    type: 'credit',
    customerId: 5,
    status: 'closed',
    lines: [{ itemId: 1, quantity: 1, rate: 30 }],
  };
  it('keeps documents whose lines are still on the invoice (amount edits allowed)', () => {
    expect(
      unmatchedDelayedDocs(
        [charge, credit],
        [
          { itemId: 1, quantity: 3, rate: 40 },
          { itemId: 1, quantity: 1, rate: -30 },
        ],
      ),
    ).toEqual([]);
  });
  it('re-opens a document whose line was removed, matching by sign', () => {
    expect(
      unmatchedDelayedDocs(
        [charge, credit],
        [{ itemId: 1, quantity: 2, rate: 50 }],
      ),
    ).toEqual([2]);
    expect(
      unmatchedDelayedDocs(
        [charge, credit],
        [{ itemId: 1, quantity: 1, rate: -30 }],
      ),
    ).toEqual([1]);
  });
  it('matches item-less lines by description, case-insensitively', () => {
    const d = {
      id: 3,
      type: 'charge',
      customerId: 5,
      status: 'closed',
      lines: [{ description: 'Fuel', quantity: 1, rate: 10 }],
    };
    expect(
      unmatchedDelayedDocs(
        [d],
        [{ description: 'fuel ', quantity: 1, rate: 12 }],
      ),
    ).toEqual([]);
    expect(
      unmatchedDelayedDocs(
        [d],
        [{ description: 'Oil', quantity: 1, rate: 12 }],
      ),
    ).toEqual([3]);
  });
  it('does not let two documents claim one line', () => {
    const c2 = { ...charge, id: 4 };
    expect(
      unmatchedDelayedDocs(
        [charge, c2],
        [{ itemId: 1, quantity: 2, rate: 50 }],
      ),
    ).toEqual([4]);
  });
});

describe('delayedListWhere', () => {
  it('filters by customer, type, status and invoice', () => {
    expect(
      delayedListWhere({
        customerId: 4,
        type: 'charge',
        status: 'closed',
        invoiceId: 9,
      }),
    ).toEqual({
      customer_id: 4,
      type: 'charge',
      status: 'closed',
      invoice_id: 9,
    });
  });

  it('treats status=all and missing filters as no filter', () => {
    expect(delayedListWhere({ status: 'all' })).toEqual({});
    expect(delayedListWhere({})).toEqual({});
  });

  it('lists only the documents on one invoice', () => {
    expect(delayedListWhere({ invoiceId: 12 })).toEqual({ invoice_id: 12 });
  });
});
