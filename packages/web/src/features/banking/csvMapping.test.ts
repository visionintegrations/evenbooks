import { describe, expect, it } from 'vitest';
import { guessCsvMapping, guessDateFormat } from './csvMapping';

describe('CSV column auto-mapping', () => {
  it('maps Date / Description / Amount (any case) and is confident', () => {
    const { mapping, confident } = guessCsvMapping(
      ['DATE', 'description', 'Amount', 'Balance'],
      [{ DATE: '2026-11-03', description: 'Coffee', Amount: '-4.50', Balance: '10' }],
    );
    expect(confident).toBe(true);
    expect(mapping).toMatchObject({
      dateColumn: 'DATE',
      descriptionColumn: 'description',
      amountColumn: 'Amount',
      amountMode: 'single',
      dateFormat: 'YYYY-MM-DD',
    });
  });

  it('falls back to a guess for other headers and asks the user', () => {
    const { mapping, confident } = guessCsvMapping(
      ['Posted', 'Details', 'Debit', 'Credit'],
      [{ Posted: '11/03/2026', Details: 'x', Debit: '4.50', Credit: '' }],
    );
    expect(confident).toBe(false);
    expect(mapping.amountMode).toBe('debit_credit');
    expect(mapping.dateFormat).toBe('MM/DD/YYYY');
  });

  it('detects date formats from the sample', () => {
    expect(guessDateFormat(['2026-01-05', '2026-12-31'])).toBe('YYYY-MM-DD');
    expect(guessDateFormat(['25/01/2026'])).toBe('DD/MM/YYYY');
    expect(guessDateFormat(['01/05/26'])).toBe('MM/DD/YY');
    expect(guessDateFormat([])).toBe('MM/DD/YYYY');
  });
});
