import * as express from 'express';
import * as request from 'supertest';
import {
  acceptanceLinkExpiryDays,
  acceptanceLinkView,
  buildLineProgress,
  buildStatusRows,
  clientIp,
  computeProgressAmounts,
  convertedEstimateChange,
  deriveEstimateStatus,
  ERRORS,
  generateAcceptanceToken,
  isFullyInvoiced,
  lineBase,
  MAX_STATUS_IDS,
  parseIdList,
  prorateDocumentAmount,
  ProgressRuleError,
  publicEstimateView,
  sameDocumentAmounts,
} from './Estimates.utils';

const lines = [
  { index: 1, quantity: 10, rate: 100 },
  { index: 2, quantity: 1, rate: 500 },
];

const errorOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProgressRuleError ? e.errorType : String(e);
  }
  return undefined;
};

describe('deriveEstimateStatus', () => {
  it('is pending by default', () => {
    expect(deriveEstimateStatus({})).toBe('pending');
  });
  it('orders converted > closed > rejected > accepted', () => {
    const all = {
      approvedAt: 'x',
      rejectedAt: 'x',
      closedAt: 'x',
      convertedToInvoiceAt: 'x',
    };
    expect(deriveEstimateStatus(all)).toBe('converted');
    expect(deriveEstimateStatus({ ...all, convertedToInvoiceAt: null })).toBe(
      'closed',
    );
    expect(deriveEstimateStatus({ approvedAt: 'x', rejectedAt: 'x' })).toBe(
      'rejected',
    );
    expect(deriveEstimateStatus({ approvedAt: 'x' })).toBe('accepted');
  });
});

describe('lineBase', () => {
  it('subtracts amount and percentage line discounts', () => {
    expect(lineBase({ index: 1, quantity: 2, rate: 50 })).toBe(100);
    expect(
      lineBase({
        index: 1,
        quantity: 2,
        rate: 50,
        discount: 10,
        discountType: 'percentage',
      }),
    ).toBe(90);
    expect(
      lineBase({
        index: 1,
        quantity: 2,
        rate: 50,
        discount: 15,
        discountType: 'amount',
      }),
    ).toBe(85);
  });
});

describe('computeProgressAmounts', () => {
  it('invoices a percentage of every line', () => {
    const p = buildLineProgress(lines, new Map());
    const out = computeProgressAmounts(p, {
      mode: 'percentage',
      percentage: 40,
    });
    expect([...out]).toEqual([
      [1, 400],
      [2, 200],
    ]);
  });

  it('runs 40% -> lines -> remaining to exactly the estimate total', () => {
    const invoiced = new Map<number, number>();
    const add = (m: Map<number, number>) =>
      m.forEach((v, k) => invoiced.set(k, (invoiced.get(k) || 0) + v));

    add(
      computeProgressAmounts(buildLineProgress(lines, invoiced), {
        mode: 'percentage',
        percentage: 40,
      }),
    );
    add(
      computeProgressAmounts(buildLineProgress(lines, invoiced), {
        mode: 'lines',
        lines: [{ estimateEntryIndex: 1, amount: 600 }],
      }),
    );
    const last = computeProgressAmounts(buildLineProgress(lines, invoiced), {
      mode: 'remaining',
    });
    expect([...last]).toEqual([[2, 300]]);
    expect(isFullyInvoiced(buildLineProgress(lines, invoiced), last)).toBe(
      true,
    );
  });

  it('rejects over-invoicing a line', () => {
    const p = buildLineProgress(lines, new Map([[1, 900]]));
    expect(
      errorOf(() =>
        computeProgressAmounts(p, {
          mode: 'lines',
          lines: [{ estimateEntryIndex: 1, amount: 100.01 }],
        }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 50 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING);
  });

  it('snaps a percentage share to the remainder within a cent', () => {
    const odd = [{ index: 1, quantity: 1, rate: 100 }];
    const invoiced = new Map([[1, 66.66]]);
    const out = computeProgressAmounts(buildLineProgress(odd, invoiced), {
      mode: 'percentage',
      percentage: 33.33,
    });
    expect(out.get(1)).toBe(33.34);
  });

  it('rejects unknown lines, bad percentages and empty requests', () => {
    const p = buildLineProgress(lines, new Map());
    expect(
      errorOf(() =>
        computeProgressAmounts(p, {
          mode: 'lines',
          lines: [{ estimateEntryIndex: 9, amount: 1 }],
        }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_LINE_NOT_FOUND);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 0 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_INVALID_PERCENTAGE);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 101 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_INVALID_PERCENTAGE);
    expect(
      errorOf(() => computeProgressAmounts(p, { mode: 'lines', lines: [] })),
    ).toBe(ERRORS.PROGRESS_INVOICE_NOTHING_TO_INVOICE);
    const done = buildLineProgress(
      lines,
      new Map([
        [1, 1000],
        [2, 500],
      ]),
    );
    expect(
      errorOf(() => computeProgressAmounts(done, { mode: 'remaining' })),
    ).toBe(ERRORS.PROGRESS_INVOICE_NOTHING_TO_INVOICE);
  });
});

describe('prorateDocumentAmount', () => {
  it('prorates by the invoiced share and gives the remainder to the last invoice', () => {
    const first = prorateDocumentAmount(100, 0, 600, 1500, false);
    expect(first).toBe(40);
    const second = prorateDocumentAmount(100, 40, 500, 1500, false);
    expect(second).toBe(33.33);
    const last = prorateDocumentAmount(100, 73.33, 400, 1500, true);
    expect(last).toBe(26.67);
    expect(first + second + last).toBeCloseTo(100, 6);
  });
  it('is zero when the estimate has no amount', () => {
    expect(prorateDocumentAmount(0, 0, 10, 10, true)).toBe(0);
  });
});

describe('generateAcceptanceToken', () => {
  it('is a 43-char url-safe token and unique', () => {
    const a = generateAcceptanceToken();
    const b = generateAcceptanceToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

describe('percentage over a line with sub-cent thousandths', () => {
  // 3 x 33.335 = 100.005: the base carries a thousandth the 2-dp share cannot hold.
  const subCent = [{ index: 1, quantity: 3, rate: 33.335 }];

  it('rounds a partial share to cents and leaves the thousandth remaining', () => {
    const progress = buildLineProgress(subCent, new Map());
    expect(progress[0].base).toBe(100.005);
    const out = computeProgressAmounts(progress, {
      mode: 'percentage',
      percentage: 50,
    });
    expect(out.get(1)).toBe(50);
  });

  it('snaps the completing share to the exact remainder instead of over-invoicing', () => {
    const half = buildLineProgress(subCent, new Map([[1, 50]]));
    const out = computeProgressAmounts(half, {
      mode: 'percentage',
      percentage: 50,
    });
    expect(out.get(1)).toBe(50.005);
    expect(isFullyInvoiced(half, out)).toBe(true);
  });

  it('100% takes the exact base, not the rounded-up 100.01', () => {
    const out = computeProgressAmounts(buildLineProgress(subCent, new Map()), {
      mode: 'percentage',
      percentage: 100,
    });
    expect(out.get(1)).toBe(100.005);
  });
});

describe('convertedEstimateChange', () => {
  const doc = {
    discount: 0,
    discountType: 'amount',
    adjustment: 0,
    entries: [
      { index: 1, itemId: 7, quantity: 10, rate: 100, description: 'Labour' },
      { index: 2, itemId: 7, quantity: 1, rate: 500 },
    ],
  };

  it('allows edits that keep every line and amount (e.g. memo, descriptions)', () => {
    const next = {
      ...doc,
      note: 'New memo',
      entries: doc.entries.map((e) => ({ ...e, description: 'Changed' })),
    };
    expect(convertedEstimateChange(doc, next)).toBeNull();
  });

  it('blocks changing a line amount, item, adding or removing a line', () => {
    const e = doc.entries;
    expect(
      convertedEstimateChange(doc, {
        ...doc,
        entries: [{ ...e[0], quantity: 11 }, e[1]],
      }),
    ).toBe('lines');
    expect(
      convertedEstimateChange(doc, {
        ...doc,
        entries: [{ ...e[0], itemId: 8 }, e[1]],
      }),
    ).toBe('lines');
    expect(convertedEstimateChange(doc, { ...doc, entries: [e[0]] })).toBe(
      'lines',
    );
    expect(
      convertedEstimateChange(doc, {
        ...doc,
        entries: [...e, { index: 3, itemId: 7, quantity: 1, rate: 1 }],
      }),
    ).toBe('lines');
  });

  it('blocks changing the document discount or adjustment', () => {
    expect(convertedEstimateChange(doc, { ...doc, discount: 10 })).toBe(
      'discount',
    );
    expect(convertedEstimateChange(doc, { ...doc, adjustment: 5 })).toBe(
      'adjustment',
    );
  });

  it('treats a missing index as the line position (as the engine does)', () => {
    const next = {
      ...doc,
      entries: doc.entries.map(({ index: _index, ...rest }) => rest),
    };
    expect(convertedEstimateChange(doc, next)).toBeNull();
  });
});

const svcErrorOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as { errorType?: string }).errorType ?? String(e);
  }
  return undefined;
};

describe('parseIdList', () => {
  it('parses comma-separated and repeated ids, dropping duplicates', () => {
    expect(parseIdList('3,1, 3')).toEqual([3, 1]);
    expect(parseIdList(['2', '5,2'])).toEqual([2, 5]);
    expect(parseIdList(undefined)).toEqual([]);
    expect(parseIdList('')).toEqual([]);
  });

  it('rejects ids that are not positive integers', () => {
    expect(svcErrorOf(() => parseIdList('1,abc'))).toBe(
      ERRORS.ESTIMATE_INVALID_IDS,
    );
    expect(svcErrorOf(() => parseIdList('0'))).toBe(
      ERRORS.ESTIMATE_INVALID_IDS,
    );
    expect(svcErrorOf(() => parseIdList('1.5'))).toBe(
      ERRORS.ESTIMATE_INVALID_IDS,
    );
  });

  it('caps the number of ids', () => {
    const many = Array.from(
      { length: MAX_STATUS_IDS + 1 },
      (_, i) => i + 1,
    ).join(',');
    expect(svcErrorOf(() => parseIdList(many))).toBe(
      ERRORS.ESTIMATE_INVALID_IDS,
    );
  });
});

describe('acceptanceLinkExpiryDays', () => {
  const today = new Date(2026, 5, 15, 13, 30);

  it('counts whole days from today to the chosen expiry date', () => {
    expect(acceptanceLinkExpiryDays('2026-06-16', today)).toBe(1);
    expect(acceptanceLinkExpiryDays('2026-07-15', today)).toBe(30);
    expect(acceptanceLinkExpiryDays('2027-06-15', today)).toBe(365);
  });

  it('rejects today, past dates, more than 365 days and invalid dates', () => {
    expect(errorOf(() => acceptanceLinkExpiryDays('2026-06-15', today))).toBe(
      ERRORS.ESTIMATE_LINK_INVALID_EXPIRY,
    );
    expect(errorOf(() => acceptanceLinkExpiryDays('2026-06-01', today))).toBe(
      ERRORS.ESTIMATE_LINK_INVALID_EXPIRY,
    );
    expect(errorOf(() => acceptanceLinkExpiryDays('2027-06-16', today))).toBe(
      ERRORS.ESTIMATE_LINK_INVALID_EXPIRY,
    );
    expect(errorOf(() => acceptanceLinkExpiryDays('2999-01-01', today))).toBe(
      ERRORS.ESTIMATE_LINK_INVALID_EXPIRY,
    );
    expect(errorOf(() => acceptanceLinkExpiryDays('not-a-date', today))).toBe(
      ERRORS.ESTIMATE_LINK_INVALID_EXPIRY,
    );
  });
});

describe('buildStatusRows', () => {
  const at = '2026-12-01T00:00:00Z';
  it('derives each status and flags open estimates with invoices as partially invoiced', () => {
    const rows = buildStatusRows(
      [
        { id: 1 },
        { id: 2, approvedAt: at },
        { id: 3, convertedToInvoiceAt: at },
        { id: 4, rejectedAt: at },
        { id: 5 },
      ],
      [{ estimateId: 5, closedAt: at }],
      [2, 3, 3],
    );
    expect(rows).toEqual([
      { estimateId: 1, status: 'pending', isPartiallyInvoiced: false },
      { estimateId: 2, status: 'accepted', isPartiallyInvoiced: true },
      { estimateId: 3, status: 'converted', isPartiallyInvoiced: false },
      { estimateId: 4, status: 'rejected', isPartiallyInvoiced: false },
      { estimateId: 5, status: 'closed', isPartiallyInvoiced: false },
    ]);
  });
});

describe('acceptanceLinkView', () => {
  const now = new Date('2026-12-13T12:00:00Z');
  it('returns the url and expiry of a live link', () => {
    expect(
      acceptanceLinkView(
        { linkId: 'tok', expiryAt: '2026-12-20T23:59:59.000Z' },
        'https://app.example',
        now,
      ),
    ).toEqual({
      token: 'tok',
      url: 'https://app.example/estimate/tok',
      expiresAt: '2026-12-20T23:59:59.000Z',
    });
  });

  it('is null when there is no link or it has expired', () => {
    expect(acceptanceLinkView(null, 'x', now)).toBeNull();
    expect(
      acceptanceLinkView(
        { linkId: 't', expiryAt: '2026-12-01T00:00:00Z' },
        'x',
        now,
      ),
    ).toBeNull();
  });

  it('keeps a link with no expiry', () => {
    expect(
      acceptanceLinkView({ linkId: 't', expiryAt: null }, '', now),
    ).toEqual({
      token: 't',
      url: '/estimate/t',
      expiresAt: null,
    });
  });
});

describe('publicEstimateView', () => {
  const estimate = {
    id: 5,
    customerId: 3,
    userId: 9,
    estimateNumber: 'EST-5',
    estimateDate: '2026-12-01',
    expirationDate: '2026-12-31',
    reference: 'PO-1',
    note: 'Thanks for asking us',
    termsConditions: 'INTERNAL: margin is thin, call first',
    memo: 'INTERNAL memo',
    sendToEmail: 'boss@example.com',
    currencyCode: 'USD',
    subtotal: 100,
    discountAmount: 0,
    adjustment: 0,
    total: 100,
    entries: [
      {
        index: 1,
        itemId: 7,
        costPrice: 40,
        item: { name: 'Work', costPrice: 40 },
        description: 'Labor',
        quantity: 1,
        rate: 100,
      },
    ],
  };
  const summary = {
    status: 'pending',
    acceptedBy: null,
    acceptedAt: null,
    declinedAt: null,
    lines: [{ index: 1, amount: 100 }],
  };
  const view = publicEstimateView({
    companyName: 'Acme',
    customerName: 'Pine Shop',
    estimate,
    summary,
  });

  it('returns only the allowlisted customer-facing fields', () => {
    expect(Object.keys(view).sort()).toEqual(
      [
        'acceptedAt',
        'acceptedBy',
        'adjustment',
        'canRespond',
        'companyName',
        'currencyCode',
        'customerName',
        'declinedAt',
        'discountAmount',
        'estimateDate',
        'estimateNumber',
        'expirationDate',
        'lines',
        'message',
        'reference',
        'status',
        'subtotal',
        'total',
      ].sort(),
    );
    expect(Object.keys(view.lines[0]).sort()).toEqual(
      ['amount', 'description', 'index', 'itemName', 'quantity', 'rate'].sort(),
    );
  });

  it('shows the message to the customer but never the internal memo or terms', () => {
    expect(view.message).toBe('Thanks for asking us');
    const json = JSON.stringify(view);
    expect(json).not.toContain('INTERNAL');
    expect(json).not.toContain('boss@example.com');
    expect(view).not.toHaveProperty('termsConditions');
    expect(view).not.toHaveProperty('memo');
  });
});

describe('sameDocumentAmounts', () => {
  it('compares amounts in thousandths and the discount type', () => {
    expect(sameDocumentAmounts({}, {})).toBe(true);
    expect(
      sameDocumentAmounts(
        { discount: 10, discountType: 'amount', adjustment: 1.5 },
        { discount: 10.0001, discountType: 'amount', adjustment: 1.5 },
      ),
    ).toBe(true);
    expect(sameDocumentAmounts({ discount: 10 }, { discount: 10.01 })).toBe(
      false,
    );
    expect(
      sameDocumentAmounts(
        { discount: 10, discountType: 'amount' },
        { discount: 10, discountType: 'percentage' },
      ),
    ).toBe(false);
    expect(sameDocumentAmounts({ adjustment: 2 }, {})).toBe(false);
  });
});

describe('clientIp', () => {
  const app = (trustProxy: boolean) => {
    const a = express();
    if (trustProxy) a.set('trust proxy', true);
    a.get('/', (req, res) => {
      res.json({ ip: clientIp(req) });
    });
    return a;
  };

  it('ignores X-Forwarded-For when trust proxy is not configured', async () => {
    const res = await request(app(false))
      .get('/')
      .set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.ip).not.toBe('203.0.113.9');
    expect(res.body.ip).toMatch(/127\.0\.0\.1|::1/);
  });

  it('uses X-Forwarded-For when trust proxy is configured', async () => {
    const res = await request(app(true))
      .get('/')
      .set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  it('falls back to the socket address and truncates to the column size', () => {
    expect(clientIp({ socket: { remoteAddress: '10.0.0.1' } } as any)).toBe(
      '10.0.0.1',
    );
    expect(clientIp({ ip: 'x'.repeat(80) } as any)).toHaveLength(64);
    expect(clientIp({} as any)).toBeNull();
  });
});
