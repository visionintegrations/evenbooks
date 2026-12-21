import { ILedgerEntry } from './types/Ledger.types';
import { ledgerNote, transformLedgerEntryToTransaction } from './utils';

describe('ledger note', () => {
  it('keeps a missing, short or exactly 255-character note', () => {
    expect(ledgerNote(undefined)).toBeUndefined();
    expect(ledgerNote('')).toBe('');
    expect(ledgerNote('a'.repeat(255))).toBe('a'.repeat(255));
    // 255 characters for MySQL, 510 UTF-16 units in JavaScript.
    expect(ledgerNote('🎵'.repeat(255))).toBe('🎵'.repeat(255));
  });

  it('shortens a longer note to 255 characters without splitting a character', () => {
    expect(ledgerNote('a'.repeat(256))).toBe(`${'a'.repeat(254)}…`);
    expect(Array.from(ledgerNote('🎵'.repeat(300)) ?? '')).toHaveLength(255);
  });

  it('is applied to the saved ledger row, and changes nothing else', () => {
    const entry = {
      date: '2026-01-02',
      debit: 10.5,
      credit: 0,
      accountId: 7,
      note: 'n'.repeat(400),
    } as unknown as ILedgerEntry;
    expect(transformLedgerEntryToTransaction(entry)).toMatchObject({
      debit: 10.5,
      credit: 0,
      accountId: 7,
      note: `${'n'.repeat(254)}…`,
    });
  });
});
