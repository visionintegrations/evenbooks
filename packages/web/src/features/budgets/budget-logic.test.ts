import { describe, expect, it } from 'vitest';
import { canWith } from '@/lib/permissions';
import type { Budget } from '@/data/types';
import {
  blankBudgetForm,
  budgetAbilities,
  budgetFormAbilities,
  copyName,
  currentFiscalYear,
  fiscalYearLabel,
  fiscalYearOptions,
  listRow,
  prefillNote,
  rangeLabel,
  rowActions,
  toBudgetInput,
  validateBudgetForm,
} from './budget-logic';

const BUDGET: Budget = {
  id: '4',
  name: 'Operating plan',
  fiscalYear: 2026,
  interval: 'quarter',
  subdivideBy: 'class',
  fromDate: '2026-07-01',
  toDate: '2027-06-30',
  hasLines: true,
  createdAt: '2026-11-02T10:20:00.000Z',
};

describe('budget permissions and row actions', () => {
  it('maps the Budget subject to abilities', () => {
    const role = canWith([
      { subject: 'Budget', action: 'View' },
      { subject: 'Budget', action: 'Edit' },
    ]);
    expect(budgetAbilities(role)).toEqual({ view: true, create: false, edit: true, delete: false });
    expect(budgetAbilities(canWith([{ subject: 'all', action: 'manage' }]))).toEqual({
      view: true,
      create: true,
      edit: true,
      delete: true,
    });
    // While the role loads every check is false; when it can't be read every check is true.
    expect(budgetAbilities(canWith(undefined)).view).toBe(false);
    expect(budgetAbilities(canWith(null)).delete).toBe(true);
  });

  it('gates pre-fill on the P&L report ability and customer subdivisions on Customer View', () => {
    expect(budgetFormAbilities(canWith([{ subject: 'Budget', action: 'Create' }]))).toEqual({
      prefill: false,
      byCustomer: false,
    });
    expect(
      budgetFormAbilities(
        canWith([
          { subject: 'Report', action: 'read-profit-loss' },
          { subject: 'Customer', action: 'View' },
        ]),
      ),
    ).toEqual({ prefill: true, byCustomer: true });
  });

  it('offers Copy only with View and Create (as the engine requires)', () => {
    expect(rowActions({ view: false, create: true, edit: false, delete: false })).toEqual([]);
    expect(rowActions({ view: true, create: true, edit: false, delete: false })).toContain('copy');
  });

  it('lists only the actions the role allows, in menu order', () => {
    expect(rowActions({ view: true, create: true, edit: true, delete: true })).toEqual([
      'edit',
      'copy',
      'overview',
      'bva',
      'delete',
    ]);
    expect(rowActions({ view: true, create: false, edit: false, delete: false })).toEqual([
      'overview',
      'bva',
    ]);
    expect(rowActions({ view: false, create: false, edit: false, delete: false })).toEqual([]);
  });
});

describe('budget list and form', () => {
  it('maps a budget to its list row', () => {
    expect(listRow(BUDGET)).toEqual({
      id: '4',
      name: 'Operating plan',
      fiscalYear: 'FY2026 (Jul 2026 - Jun 2027)',
      interval: 'Quarterly',
      subdividedBy: 'Class',
      created: '2026-11-02',
    });
    expect(listRow({ ...BUDGET, subdivideBy: 'none', createdAt: null })).toMatchObject({
      subdividedBy: '',
      created: '',
    });
    expect(rangeLabel('2026-01-01', '2026-12-31')).toBe('Jan 2026 - Dec 2026');
  });

  it('offers the current fiscal year ±2 and labels them', () => {
    expect(fiscalYearOptions(2026)).toEqual([2024, 2025, 2026, 2027, 2028]);
    expect(fiscalYearLabel(2026, 1)).toBe('FY2026 (Jan 2026 - Dec 2026)');
    expect(fiscalYearLabel(2026, 7)).toBe('FY2026 (Jul 2026 - Jun 2027)');
    expect(currentFiscalYear('2025-07-01', '2026-03-10')).toBe(2025);
    expect(currentFiscalYear(undefined, '2026-03-10')).toBe(2026);
  });

  it('validates and maps the Add budget form', () => {
    const f = blankBudgetForm(2026);
    expect(validateBudgetForm(f)).toEqual({ name: 'Give the budget a name.' });
    const filled = { ...f, name: '  Plan 2026 ' };
    expect(validateBudgetForm(filled)).toEqual({});
    expect(toBudgetInput(filled)).toEqual({
      name: 'Plan 2026',
      fiscalYear: 2026,
      interval: 'month',
      subdivideBy: 'none',
      prefillYear: null,
    });
    expect(toBudgetInput({ ...filled, prefill: 'actuals', prefillYear: 2025 }).prefillYear).toBe(2025);
    expect(copyName('Plan')).toBe('Plan (copy)');
  });
});

describe('pre-fill note', () => {
  it('says how much of the actuals had no class, location or customer', () => {
    expect(prefillNote({ ...BUDGET, prefillUnassigned: 7250 })).toBe(
      'Pre-filled actuals of 72.50 had no class, so they were not added to this budget.',
    );
    expect(prefillNote({ ...BUDGET, subdivideBy: 'customer', prefillUnassigned: 100 })).toContain(
      'had no customer',
    );
  });

  it('says nothing when everything was added', () => {
    expect(prefillNote(BUDGET)).toBeNull();
    expect(prefillNote({ ...BUDGET, prefillUnassigned: 0 })).toBeNull();
  });
});
