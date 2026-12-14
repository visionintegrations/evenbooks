import { describe, expect, it } from 'vitest';
import {
  builderRowHref,
  chipComplete,
  chipLabel,
  defaultState,
  moveColumn,
  setGroupLevel,
  specToState,
  stateToSpec,
  toggleColumn,
} from './logic';
import type { BuilderField, ReportSpec } from './types';

const fields: BuilderField[] = [
  {
    key: 'account_type',
    label: 'Account type',
    type: 'text',
    filterKind: 'enum',
    groupable: true,
    aggregations: ['count'],
    custom: false,
    options: [
      { value: 'income', label: 'Income' },
      { value: 'expense', label: 'Expenses' },
    ],
  },
  {
    key: 'memo',
    label: 'Memo/Description',
    type: 'text',
    filterKind: 'text',
    groupable: false,
    aggregations: ['count'],
    custom: false,
  },
  {
    key: 'cf_4',
    label: 'Crew',
    type: 'text',
    filterKind: 'enum',
    groupable: true,
    aggregations: ['count'],
    custom: true,
    options: [{ value: 'North', label: 'North' }],
  },
  {
    key: 'account',
    label: 'Account',
    type: 'text',
    filterKind: 'ids',
    groupable: true,
    aggregations: ['count'],
    custom: false,
  },
];

describe('report builder logic', () => {
  it('moves columns by drag order and toggles them', () => {
    expect(moveColumn(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveColumn(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveColumn(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
    expect(toggleColumn(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleColumn(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('labels filter chips and knows when they are complete', () => {
    expect(chipLabel({ field: 'account_type', op: 'in', value: ['income', 'expense'] }, fields)).toBe(
      'Account type is any of Income, Expenses',
    );
    expect(chipLabel({ field: 'memo', op: 'contains', value: 'rent' }, fields)).toBe(
      'Memo/Description contains “rent”',
    );
    expect(chipLabel({ field: 'cf_4', op: 'is_empty' }, fields)).toBe('Crew is empty');
    expect(chipLabel({ field: 'account', op: 'in', value: [7] }, fields, { 'account:7': 'Sales' })).toBe(
      'Account is any of Sales',
    );
    expect(chipComplete({ field: 'memo', op: 'contains', value: ' ' })).toBe(false);
    expect(chipComplete({ field: 'account', op: 'in', value: [] })).toBe(false);
    expect(chipComplete({ field: 'cf_4', op: 'not_empty' })).toBe(true);
  });

  it('builds the spec: incomplete chips dropped, period resolved, pivot clears columns and groups', () => {
    const state = {
      ...defaultState(),
      columns: ['date', 'amount'],
      groupBy: ['account'],
      period: 'this_year',
      filters: [
        { id: '1', field: 'memo', op: 'contains' as const, value: '' },
        { id: '2', field: 'cf_4', op: 'eq' as const, value: 'North' },
        { id: '3', field: 'cf_4', op: 'not_empty' as const, value: 'x' },
      ],
    };
    const spec = stateToSpec(state, '2026-05-10', 1);
    expect(spec.filters).toEqual([
      { field: 'cf_4', op: 'eq', value: 'North' },
      { field: 'cf_4', op: 'not_empty' },
    ]);
    expect(spec.dateRange).toEqual({ preset: 'this_year', from: '2026-01-01', to: '2026-12-31' });
    expect(spec.groupBy).toEqual(['account']);
    const pivot = stateToSpec(
      { ...state, pivot: { rowField: 'account', columnField: 'cf_4', measure: 'amount', aggregate: 'sum' } },
      '2026-05-10',
      1,
    );
    expect(pivot.columns).toEqual([]);
    expect(pivot.groupBy).toEqual([]);
    expect(stateToSpec(defaultState('customers'), '2026-05-10', 1).dateRange).toBeUndefined();
  });

  it('round-trips a saved spec to UI state and back', () => {
    const spec: ReportSpec = {
      source: 'transactions',
      columns: ['account', 'net'],
      filters: [{ field: 'account_type', op: 'in', value: ['income'] }],
      groupBy: ['account', 'month'],
      sort: [{ field: 'net', direction: 'desc' }],
      pivot: null,
      detail: false,
      basis: 'cash',
      dateRange: { preset: 'custom', from: '2026-01-01', to: '2026-03-31' },
      title: 'Quarter',
    };
    const state = specToState(spec);
    expect(state.period).toBe('custom');
    expect(state.filters[0]?.id).toMatch(/^chip-/);
    expect(stateToSpec(state, '2026-05-10', 1)).toEqual(spec);
  });

  it('sets group levels (two at most, no duplicates)', () => {
    expect(setGroupLevel([], 0, 'account')).toEqual(['account']);
    expect(setGroupLevel(['account'], 1, 'month')).toEqual(['account', 'month']);
    expect(setGroupLevel(['account', 'month'], 1, 'account')).toEqual(['account']);
    expect(setGroupLevel(['account', 'month'], 0, null)).toEqual([]);
    expect(setGroupLevel([], 1, 'month')).toEqual(['month']);
  });

  it('opens rows on their form or contact page', () => {
    expect(builderRowHref({ referenceType: 'SaleInvoice', referenceId: '5' })).toBe('/invoices/5');
    expect(builderRowHref({ referenceType: 'Customer', referenceId: '3' })).toBe('/customers/3');
    expect(builderRowHref({ referenceType: 'ManualJournal', referenceId: '1' })).toBeNull();
  });
});
