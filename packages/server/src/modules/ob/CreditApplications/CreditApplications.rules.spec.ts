import {
  ascendingIds,
  assertWithinDue,
  assertWithinRemaining,
  CREDIT_APPLICATION_INVALID,
  CREDIT_EXCEEDS_REMAINING,
  INVOICE_EXCEEDS_DUE,
  sumPerTarget,
  toMilli,
  validateGroups,
} from './CreditApplications.rules';

const g = (sourceId: number, ...entries: [number, number][]) => ({
  sourceId,
  entries: entries.map(([targetId, amount]) => ({ targetId, amount })),
});

describe('CreditApplications rules (P4 D5)', () => {
  it('refuses the same credit twice', () => {
    expect(() =>
      validateGroups('credit memo', [g(1, [10, 5]), g(1, [11, 5])]),
    ).toThrow(
      expect.objectContaining({ errorType: CREDIT_APPLICATION_INVALID }),
    );
  });

  it('refuses zero and negative amounts and the same invoice twice in one credit', () => {
    expect(() => validateGroups('credit memo', [g(1, [10, 0])])).toThrow(
      expect.objectContaining({ errorType: CREDIT_APPLICATION_INVALID }),
    );
    expect(() => validateGroups('credit memo', [g(1, [10, -1])])).toThrow(
      expect.objectContaining({ errorType: CREDIT_APPLICATION_INVALID }),
    );
    expect(() =>
      validateGroups('credit memo', [g(1, [10, 1], [10, 2])]),
    ).toThrow(
      expect.objectContaining({ errorType: CREDIT_APPLICATION_INVALID }),
    );
  });

  it('sums entries per invoice across credits in mills', () => {
    const sums = sumPerTarget([g(1, [10, 0.1], [11, 5]), g(2, [10, 0.2])]);
    expect(sums.get(10)).toBe(300);
    expect(sums.get(11)).toBe(5000);
  });

  it('two entries that each fit but together exceed the due amount are refused', () => {
    const sums = sumPerTarget([g(1, [10, 60]), g(2, [10, 60])]);
    expect(() =>
      assertWithinDue(sums, new Map([[10, toMilli(100)]]), INVOICE_EXCEEDS_DUE),
    ).toThrow(expect.objectContaining({ errorType: INVOICE_EXCEEDS_DUE }));
    expect(() =>
      assertWithinDue(
        sumPerTarget([g(1, [10, 40]), g(2, [10, 60])]),
        new Map([[10, toMilli(100)]]),
        INVOICE_EXCEEDS_DUE,
      ),
    ).not.toThrow();
  });

  it('a credit spread over several invoices cannot exceed its remaining credit', () => {
    expect(() =>
      assertWithinRemaining(g(1, [10, 20], [11, 15]), toMilli(30)),
    ).toThrow(expect.objectContaining({ errorType: CREDIT_EXCEEDS_REMAINING }));
    expect(() =>
      assertWithinRemaining(g(1, [10, 20], [11, 10]), toMilli(30)),
    ).not.toThrow();
  });

  it('locks in ascending id order, each id once', () => {
    expect(ascendingIds([12, 3, 12, 7])).toEqual([3, 7, 12]);
  });
});
