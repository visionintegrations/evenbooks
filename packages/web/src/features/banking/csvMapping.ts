import type { CsvDateFormat, CsvMapping } from '@/data/banking/types';

/** Guesses the date format from sample values: ISO `YYYY-MM-DD` is unambiguous; otherwise US order. */
export function guessDateFormat(values: string[]): CsvDateFormat {
  const v = values.map((x) => x.trim()).filter(Boolean);
  if (v.length && v.every((x) => /^\d{4}-\d{1,2}-\d{1,2}$/.test(x))) return 'YYYY-MM-DD';
  if (v.some((x) => /^(1[3-9]|2\d|3[01])\/\d{1,2}\/\d{2,4}$/.test(x))) {
    return v.every((x) => /\/\d{4}$/.test(x)) ? 'DD/MM/YYYY' : 'DD/MM/YY';
  }
  if (v.length && v.every((x) => /\/\d{2}$/.test(x))) return 'MM/DD/YY';
  return 'MM/DD/YYYY';
}

/**
 * First-guess CSV mapping. `confident` is true when the file has columns named exactly Date,
 * Description and Amount (any case), so the wizard can skip the mapping step.
 */
export function guessCsvMapping(
  cols: string[],
  sample: Record<string, string>[],
): { mapping: CsvMapping; confident: boolean } {
  const exact = (name: string) => cols.find((c) => c.trim().toLowerCase() === name) ?? '';
  const find = (re: RegExp) => cols.find((c) => re.test(c)) ?? '';
  const dateColumn = exact('date') || find(/date/i) || (cols[0] ?? '');
  const descriptionColumn = exact('description') || find(/desc|memo|name|detail/i) || (cols[1] ?? '');
  const amountColumn = exact('amount') || find(/amount/i) || (cols[2] ?? '');
  const twoColumns = !exact('amount') && !!find(/debit/i) && !!find(/credit/i);
  return {
    mapping: {
      dateColumn,
      descriptionColumn,
      amountMode: twoColumns ? 'debit_credit' : 'single',
      amountColumn,
      debitColumn: find(/debit/i),
      creditColumn: find(/credit/i),
      negate: false,
      dateFormat: guessDateFormat(sample.map((r) => r[dateColumn] ?? '')),
    },
    confident: !!(exact('date') && exact('description') && exact('amount')),
  };
}
