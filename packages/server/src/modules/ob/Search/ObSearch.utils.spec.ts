import {
  SCORE,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  clampLimit,
  escapeLike,
  normaliseQuery,
  parseAmountQuery,
  parseTypes,
  rankResults,
  scoreCandidate,
  textScore,
} from './ObSearch.utils';
import { OB_ENTITY_TYPES } from './ObEntityTypes';

describe('parseAmountQuery', () => {
  it('accepts plain, dollar and thousands-separated amounts', () => {
    expect(parseAmountQuery('1800')).toBe(1800);
    expect(parseAmountQuery('$1,234.50')).toBe(1234.5);
    expect(parseAmountQuery(' 45.1 ')).toBe(45.1);
    expect(parseAmountQuery('-20')).toBe(-20);
  });

  it('rejects text and sub-cent precision', () => {
    expect(parseAmountQuery('INV-1001')).toBeNull();
    expect(parseAmountQuery('12.345')).toBeNull();
    expect(parseAmountQuery('1e3')).toBeNull();
    expect(parseAmountQuery('')).toBeNull();
  });
});

describe('escapeLike', () => {
  it('escapes LIKE wildcards and the escape char', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
    expect(escapeLike('plain')).toBe('plain');
  });
});

describe('normaliseQuery', () => {
  it('trims', () => expect(normaliseQuery('  smith ')).toBe('smith'));
  it('rejects empty and whitespace', () => {
    expect(() => normaliseQuery('   ')).toThrow(/Enter text/);
    expect(() => normaliseQuery(undefined)).toThrow(/Enter text/);
  });
  it('rejects over-long text', () => {
    expect(() => normaliseQuery('x'.repeat(101))).toThrow(/100/);
  });
});

describe('parseTypes', () => {
  it('defaults to every type', () => {
    expect(parseTypes(undefined)).toEqual([...OB_ENTITY_TYPES]);
    expect(parseTypes('')).toEqual([...OB_ENTITY_TYPES]);
  });
  it('parses and de-duplicates a csv', () => {
    expect(parseTypes('invoice, bill,invoice')).toEqual(['invoice', 'bill']);
  });
  it('rejects unknown types', () => {
    expect(() => parseTypes('invoice,widget')).toThrow(/widget/);
  });
});

describe('clampLimit', () => {
  it('defaults and caps', () => {
    expect(clampLimit(undefined)).toBe(SEARCH_DEFAULT_LIMIT);
    expect(clampLimit(0)).toBe(SEARCH_DEFAULT_LIMIT);
    expect(clampLimit(5)).toBe(5);
    expect(clampLimit(500)).toBe(SEARCH_MAX_LIMIT);
  });
});

describe('scoring', () => {
  it('exact > prefix > contains, case-insensitive', () => {
    expect(textScore('INV-1001', 'inv-1001')).toBe(SCORE.exact);
    expect(textScore('INV-1001', 'inv')).toBe(SCORE.prefix);
    expect(textScore('INV-1001', '100')).toBe(SCORE.contains);
    expect(textScore(null, 'x')).toBe(0);
    expect(textScore('abc', 'z')).toBe(0);
  });

  it('secondary fields rank below primary ones', () => {
    const primary = scoreCandidate(
      [{ name: 'number', value: 'A-1' }],
      'a-1',
      null,
      null,
    );
    const secondary = scoreCandidate(
      [{ name: 'reference', value: 'A-1', secondary: true }],
      'a-1',
      null,
      null,
    );
    expect(primary).toEqual({ score: SCORE.exact, matchedOn: 'number' });
    expect(secondary.score).toBe(SCORE.exact - SCORE.secondaryPenalty);
    expect(secondary.matchedOn).toBe('reference');
  });

  it('amount matches to the cent', () => {
    expect(scoreCandidate([], '1800', 1800, 1800)).toEqual({
      score: SCORE.amount,
      matchedOn: 'amount',
    });
    expect(scoreCandidate([], '1800', 1800.01, 1800).score).toBe(0);
    // A text match beats the amount match.
    expect(
      scoreCandidate([{ name: 'number', value: '1800' }], '1800', 1800, 1800),
    ).toEqual({ score: SCORE.exact, matchedOn: 'number' });
  });
});

describe('rankResults', () => {
  const r = (id: number, score: number, date: string | null = null) =>
    ({
      type: 'invoice',
      id,
      title: '',
      subtitle: null,
      amount: null,
      date,
      matchedOn: 'x',
      score,
    }) as any;

  it('sorts by score, then newest date, then highest id, and cuts to limit', () => {
    const ranked = rankResults(
      [
        r(1, 50, '2026-01-01'),
        r(2, 100),
        r(3, 50, '2026-02-01'),
        r(4, 50, '2026-02-01'),
        r(5, 0),
      ],
      3,
    );
    expect(ranked.map((x) => x.id)).toEqual([2, 4, 3]);
  });
});
