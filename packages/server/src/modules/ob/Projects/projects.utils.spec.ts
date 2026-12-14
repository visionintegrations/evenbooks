import {
  canTransition,
  projectIdsOf,
  validateDocumentProjects,
} from './projects.utils';
import { marginPercent, serializeTotals, sumProjectGl } from './profitability';

const errorType = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M7.2 project status transitions', () => {
  it('allows the reversible transitions only', () => {
    expect(canTransition('in_progress', 'completed')).toBe(true);
    expect(canTransition('in_progress', 'canceled')).toBe(true);
    expect(canTransition('completed', 'in_progress')).toBe(true);
    expect(canTransition('completed', 'canceled')).toBe(true);
    expect(canTransition('canceled', 'in_progress')).toBe(true);
    expect(canTransition('canceled', 'completed')).toBe(false);
    expect(canTransition('in_progress', 'in_progress')).toBe(false);
    expect(canTransition(null, 'completed')).toBe(true);
    expect(canTransition('in_progress', 'archived')).toBe(false);
  });
});

describe('M7.2 document project validation (AR2)', () => {
  const projects = [
    { id: 1, contactId: 10, status: 'in_progress' },
    { id: 2, contactId: 11, status: 'in_progress' },
    { id: 3, contactId: 10, status: 'canceled' },
  ];
  it('requires the project to exist', () => {
    expect(errorType(() => validateDocumentProjects(projects, [9], 10))).toBe(
      'PROJECT_NOT_FOUND',
    );
  });
  it('matches the sales document customer', () => {
    expect(() => validateDocumentProjects(projects, [1], 10)).not.toThrow();
    expect(errorType(() => validateDocumentProjects(projects, [2], 10))).toBe(
      'PROJECT_CUSTOMER_MISMATCH',
    );
  });
  it('ignores the customer for purchases and journals', () => {
    expect(() =>
      validateDocumentProjects(projects, [1, 2], null),
    ).not.toThrow();
  });
  it('refuses new tagging on canceled projects but keeps existing tags', () => {
    expect(errorType(() => validateDocumentProjects(projects, [3], 10))).toBe(
      'PROJECT_NOT_ACTIVE',
    );
    expect(() =>
      validateDocumentProjects(projects, [3], 10, [3]),
    ).not.toThrow();
  });
  it('dedupes ids', () => {
    expect(projectIdsOf([1, '1', null, undefined, 2, ''])).toEqual([1, 2]);
  });
});

describe('M7.2 profitability (AR7)', () => {
  const accounts = new Map([
    [1, { accountType: 'income', normal: 'credit' }],
    [2, { accountType: 'expense', normal: 'debit' }],
    [3, { accountType: 'accounts-receivable', normal: 'debit' }],
    [4, { accountType: 'cost-of-goods-sold', normal: 'debit' }],
    [5, { accountType: 'other-income', normal: 'credit' }],
  ]);

  it('reproduces the worked example', () => {
    const rows = [
      { projectId: 7, accountId: 1, debit: 0n, credit: 600000n },
      { projectId: 7, accountId: 3, debit: 600000n, credit: 0n },
      { projectId: 7, accountId: 2, debit: 400000n, credit: 0n },
      { projectId: null, accountId: 1, debit: 0n, credit: 50000n },
    ];
    const sums = sumProjectGl(rows, accounts);
    const p = sums.get(7)!;
    p.laborCost = 225000n;
    expect(serializeTotals(p)).toEqual({
      income: 600,
      costsInBooks: 400,
      laborCost: 225,
      totalCosts: 625,
      profit: -25,
      marginPercent: -4.17,
    });
    expect(sums.get(null)!.income).toBe(50000n);
  });

  it('nets a void reversal to zero', () => {
    const rows = [
      { projectId: 7, accountId: 1, debit: 0n, credit: 600000n },
      { projectId: 7, accountId: 1, debit: 600000n, credit: 0n },
      { projectId: 7, accountId: 4, debit: 1000n, credit: 0n },
      { projectId: 7, accountId: 5, debit: 0n, credit: 2000n },
    ];
    const t = sumProjectGl(rows, accounts).get(7)!;
    expect(t.income).toBe(2000n);
    expect(t.costsInBooks).toBe(1000n);
  });

  it('computes margin with 2 decimals', () => {
    expect(marginPercent(1n, 3n)).toBe(33.33);
    expect(marginPercent(2n, 3n)).toBe(66.67);
    expect(marginPercent(-25n, 600n)).toBe(-4.17);
    expect(marginPercent(5n, 0n)).toBeNull();
  });
});
