import { describe, expect, it } from 'vitest';
import { mergeCommitResults, type QboCommitResult, type QboPlanRow } from '@/data/engine/qboImport';
import { RATE_SOURCE_LABELS, stepFor } from './import-logic';
import { rowErrorText } from './messages';
import { hasForeignRows } from './PreviewTable';

/** G38 slice 4 (design m8-g38-import.md, "Slice 4"): FX payments, vendor credit discounts, partial applies. */

const row = (data: Record<string, unknown>): QboPlanRow => ({
  row: 2,
  rows: [2],
  key: 'P-1',
  action: 'create',
  entityId: null,
  errors: [],
  warnings: [],
  data,
});

describe('G38 slice 4 web', () => {
  it('maps currency and exchange rate on payments, and the discount on vendor credits', () => {
    const fields = (r: Parameters<typeof stepFor>[0]) => stepFor(r).fields.map((f) => [f.field, f.label]);
    for (const r of ['payments-received', 'bill-payments'] as const) {
      expect(fields(r)).toEqual(
        expect.arrayContaining([
          ['currency', 'Currency'],
          ['exchangeRate', 'Exchange rate'],
        ]),
      );
    }
    expect(fields('vendor-credits')).toContainEqual(['discount', 'Discount']);
  });

  it('previews currency, rate, its source and the home total, only for foreign rows', () => {
    const cols = stepFor('payments-received').preview;
    expect(cols.filter((c) => c.foreignOnly).map((c) => c.label)).toEqual([
      'Currency',
      'Exchange rate',
      'Rate from',
      'Home total',
    ]);
    expect(RATE_SOURCE_LABELS.file).toBe('From file');
    expect(hasForeignRows([row({ rateSource: 'home' }), row({})])).toBe(false);
    expect(hasForeignRows([row({ rateSource: 'home' }), row({ rateSource: 'resolved' })])).toBe(true);
  });

  it('explains currency mismatches with the allowed currency', () => {
    expect(
      rowErrorText({
        code: 'CURRENCY_MISMATCH',
        message: 'engine text',
        details: { field: 'currency_code', currencyCode: 'GBP', allowed: ['EUR'] },
      }),
    ).toBe("GBP doesn't match; use EUR");
    expect(rowErrorText({ code: 'INVALID_EXCHANGE_RATE', message: '' })).toMatch(/greater than 0/);
  });

  it('adds up credits that were not fully applied across batches', () => {
    const base: QboCommitResult = {
      resource: 'vendor-credits',
      source: 'qbo',
      totalRows: 2,
      skipped: 0,
      created: 1,
      updated: 0,
      matched: 0,
      failed: 0,
      applyFailed: 1,
      rows: [],
    };
    expect(mergeCommitResults(base, { ...base, applyFailed: undefined }).applyFailed).toBe(1);
    expect(mergeCommitResults(base, base).applyFailed).toBe(2);
  });
});
