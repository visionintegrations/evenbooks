import { createHash } from 'crypto';

export interface DedupeInput {
  date: string;
  amountMilli: number;
  description: string;
  fitid?: string | null;
}

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * De-dup key per bank account: `fitid:<FITID>` when the bank gives one, otherwise
 * `h:<sha256(date|amount|description|n)>`, n = occurrence number of the same tuple in the file,
 * so two identical lines in one file both import while re-importing the file imports nothing.
 */
export function assignDedupeKeys<T extends DedupeInput>(
  rows: T[],
): Array<T & { dedupeKey: string }> {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    if (row.fitid) return { ...row, dedupeKey: `fitid:${row.fitid.trim()}` };
    const base = `${row.date}|${row.amountMilli}|${normalize(row.description || '')}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const hash = createHash('sha256').update(`${base}|${n}`).digest('hex');
    return { ...row, dedupeKey: `h:${hash}` };
  });
}
