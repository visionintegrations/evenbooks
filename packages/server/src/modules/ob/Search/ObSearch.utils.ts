import { ServiceError } from '@/modules/Items/ServiceError';
import { OB_ENTITY_TYPES, ObEntityType, isObEntityType } from './ObEntityTypes';

export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_MAX_QUERY_LENGTH = 100;

export const SCORE = {
  exact: 100,
  prefix: 75,
  contains: 50,
  amount: 40,
  /** Subtracted when the match is on a secondary field (reference, email, contact name). */
  secondaryPenalty: 10,
};

export interface ObSearchResult {
  type: ObEntityType;
  id: number;
  title: string;
  subtitle: string | null;
  amount: number | null;
  date: string | null;
  matchedOn: string;
  score: number;
}

/** Escapes LIKE wildcards so `q` matches literally (MySQL default escape char is `\`). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Parses `q` as a money amount: `1234.5`, `$1,234.50`, `-20`. Returns the value rounded to cents, or null.
 */
export function parseAmountQuery(q: string): number | null {
  const cleaned = q.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Validates and normalises the search text. */
export function normaliseQuery(q: unknown): string {
  const text = typeof q === 'string' ? q.trim() : '';
  if (!text) {
    throw new ServiceError(
      'SEARCH_QUERY_REQUIRED',
      'Enter text to search for.',
    );
  }
  if (text.length > SEARCH_MAX_QUERY_LENGTH) {
    throw new ServiceError(
      'SEARCH_QUERY_TOO_LONG',
      `Search text is limited to ${SEARCH_MAX_QUERY_LENGTH} characters.`,
    );
  }
  return text;
}

/** `types=invoice,bill` → validated list; empty/omitted → every type. */
export function parseTypes(types: unknown): ObEntityType[] {
  if (types === undefined || types === null || types === '') {
    return [...OB_ENTITY_TYPES];
  }
  const list = (Array.isArray(types) ? types.join(',') : String(types))
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const unknown = list.filter((t) => !isObEntityType(t));
  if (unknown.length) {
    throw new ServiceError(
      'SEARCH_TYPE_UNKNOWN',
      `Unknown search type(s): ${unknown.join(', ')}.`,
      { allowed: OB_ENTITY_TYPES },
    );
  }
  return [...new Set(list)] as ObEntityType[];
}

export function clampLimit(limit: unknown): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return SEARCH_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), SEARCH_MAX_LIMIT);
}

/** Text score of one field: exact > prefix > contains, 0 for no match. */
export function textScore(value: unknown, q: string): number {
  if (value === null || value === undefined) return 0;
  const v = String(value).toLowerCase();
  const needle = q.toLowerCase();
  if (!v || !needle) return 0;
  if (v === needle) return SCORE.exact;
  if (v.startsWith(needle)) return SCORE.prefix;
  if (v.includes(needle)) return SCORE.contains;
  return 0;
}

export interface ScoreField {
  name: string;
  value: unknown;
  secondary?: boolean;
}

/** Best score across the candidate's fields, plus the field that produced it. */
export function scoreCandidate(
  fields: ScoreField[],
  q: string,
  amount: number | null | undefined,
  amountQuery: number | null,
): { score: number; matchedOn: string } {
  let best = { score: 0, matchedOn: '' };
  for (const f of fields) {
    const raw = textScore(f.value, q);
    const score = raw && f.secondary ? raw - SCORE.secondaryPenalty : raw;
    if (score > best.score) best = { score, matchedOn: f.name };
  }
  if (
    amountQuery !== null &&
    amount !== null &&
    amount !== undefined &&
    Math.round(Number(amount) * 100) === Math.round(amountQuery * 100) &&
    SCORE.amount > best.score
  ) {
    best = { score: SCORE.amount, matchedOn: 'amount' };
  }
  return best;
}

/** Highest score first; ties go to the newer date, then the higher id. */
export function rankResults(
  results: ObSearchResult[],
  limit: number,
): ObSearchResult[] {
  return [...results]
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.date || '').localeCompare(a.date || '') ||
        b.id - a.id,
    )
    .slice(0, limit);
}
