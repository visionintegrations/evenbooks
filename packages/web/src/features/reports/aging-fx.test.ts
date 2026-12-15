import { describe, expect, it } from 'vitest';
import type { FxSettings } from '@/data/types';
import {
  AMBIGUOUS_NAME_HINT,
  FOREIGN_BALANCE_KEY,
  foreignBalances,
  withForeignBalanceColumn,
} from './aging-fx';
import type { ReportTable } from './report-model';

const ON: FxSettings = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
const contacts = [
  { id: '1', displayName: 'Konditorei Abendrot', currency: 'EUR' },
  { id: '2', displayName: 'Harbor Supply', currency: 'USD' },
];

const table: ReportTable = {
  title: 'A/R Aging Summary',
  columns: [
    { key: 'c0', label: '', type: 'text' },
    { key: 'c1', label: 'Current', type: 'money' },
    { key: 'c2', label: 'Total', type: 'money' },
  ],
  rows: [
    { id: 'a', kind: 'data', cells: { c0: 'Konditorei Abendrot', c1: '720.00', c2: '720.00' } },
    { id: 'b', kind: 'data', cells: { c0: 'Harbor Supply', c1: '100.00', c2: '100.00' } },
    { id: 't', kind: 'total', cells: { c0: 'Total', c1: '820.00', c2: '820.00' } },
  ],
};

describe('aging summary foreign balance column (M8-FX slice 4)', () => {
  it('sums each foreign contact’s open documents dated on or before the as-of date', () => {
    const b = foreignBalances(
      [
        { contactId: '1', date: '2026-11-01', open: 60000, posted: true, currency: 'EUR' },
        { contactId: '1', date: '2026-11-20', open: 5000, posted: true },
        { contactId: '1', date: '2026-12-10', open: 9900, posted: true }, // after the as-of date
        { contactId: '1', date: '2026-11-05', open: 7000, posted: false }, // draft
        { contactId: '2', date: '2026-11-01', open: 10000, posted: true }, // home contact
      ],
      contacts,
      '2026-11-30',
      ON,
    );
    expect([...b]).toEqual([['1', { currency: 'EUR', amount: 65000 }]]);
    expect(
      foreignBalances(
        [{ contactId: '1', date: '2026-11-01', open: 1, posted: true }],
        contacts,
        '2026-11-30',
        { ...ON, enabled: false },
      ).size,
    ).toBe(0);
  });

  it('adds the column with the foreign balance on the contact’s row only', () => {
    const out = withForeignBalanceColumn(
      table,
      contacts,
      new Map([['1', { currency: 'EUR', amount: 60000 }]]),
    );
    expect(out.columns.at(-1)).toEqual({ key: FOREIGN_BALANCE_KEY, label: 'Foreign balance', type: 'text' });
    expect(out.rows.map((r) => r.cells[FOREIGN_BALANCE_KEY])).toEqual(['600.00 EUR', '', '']);
    // Home totals stay the engine's.
    expect(out.rows[2]!.cells.c2).toBe('820.00');
  });

  it('shows a dash with a hint, never a guess, when a name belongs to more than one contact', () => {
    // A EUR and a USD contact share the name; the EUR one has a foreign balance.
    const dupes = [...contacts, { id: '3', displayName: 'Konditorei Abendrot ', currency: 'USD' }];
    const out = withForeignBalanceColumn(table, dupes, new Map([['1', { currency: 'EUR', amount: 60000 }]]));
    expect(out.rows.map((r) => r.cells[FOREIGN_BALANCE_KEY])).toEqual(['—', '', '']);
    expect(out.rows[0]!.hints).toEqual({ [FOREIGN_BALANCE_KEY]: AMBIGUOUS_NAME_HINT });
    expect(out.rows[1]!.hints).toBeUndefined();
    // Two foreign contacts with the same name: still a dash.
    const twoEur = [...contacts, { id: '4', displayName: 'Konditorei Abendrot', currency: 'EUR' }];
    const both = withForeignBalanceColumn(
      table,
      twoEur,
      new Map([
        ['1', { currency: 'EUR', amount: 60000 }],
        ['4', { currency: 'EUR', amount: 1000 }],
      ]),
    );
    expect(both.rows[0]!.cells[FOREIGN_BALANCE_KEY]).toBe('—');
  });

  it('leaves the table untouched when nothing is foreign', () => {
    expect(withForeignBalanceColumn(table, contacts, new Map())).toBe(table);
  });
});
