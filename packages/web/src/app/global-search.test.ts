import { describe, expect, it } from 'vitest';
import type { EngineSearchResult } from '@/data/types';
import { engineSearchRow, searchResultPath } from './global-search';

const hit = (o: Partial<EngineSearchResult>): EngineSearchResult => ({
  type: 'invoice',
  id: '7',
  title: 'Invoice #1001',
  subtitle: 'Cove Kite Shop',
  amount: 25_000,
  date: '2026-12-05',
  matchedOn: 'number',
  ...o,
});

describe('global search results (M8 P6)', () => {
  it('opens each result in its form', () => {
    expect(searchResultPath({ type: 'invoice', id: '7' })).toBe('/invoices/7');
    expect(searchResultPath({ type: 'bill', id: '3' })).toBe('/bills/3');
    expect(searchResultPath({ type: 'payment_received', id: '4' })).toBe('/payments/4');
    expect(searchResultPath({ type: 'bill_payment', id: '5' })).toBe('/bill-payments/5');
    expect(searchResultPath({ type: 'customer', id: '1' })).toBe('/customers/1');
    expect(searchResultPath({ type: 'vendor', id: '2' })).toBe('/vendors/2');
    expect(searchResultPath({ type: 'item', id: '8' })).toBe('/products/8');
    expect(searchResultPath({ type: 'account', id: '9' })).toBe('/chart-of-accounts/9');
    expect(searchResultPath({ type: 'expense', id: '6' })).toBe('/expenses/6');
    expect(searchResultPath({ type: 'manual_journal', id: '10' })).toBe('/journal-entries/10');
    expect(searchResultPath({ type: 'estimate', id: '11' })).toBe('/estimates/11');
  });

  it('falls back to the list for types without a form yet', () => {
    expect(searchResultPath({ type: 'receipt', id: '1' })).toBe('/sales/all');
    expect(searchResultPath({ type: 'credit_note', id: '1' })).toBe('/sales/all');
    expect(searchResultPath({ type: 'bank_deposit', id: '1' })).toBe('/banking');
  });

  it('groups transactions with contact, date and amount; contacts with their type', () => {
    expect(engineSearchRow(hit({}))).toEqual({
      group: 'Transactions',
      label: 'Invoice #1001',
      sub: 'Cove Kite Shop · 12/05/2026 · $250.00',
      to: '/invoices/7',
    });
    expect(
      engineSearchRow(
        hit({ type: 'customer', id: '1', title: 'Cove Kite Shop', subtitle: '', amount: 0, date: null }),
      ),
    ).toEqual({ group: 'Contacts', label: 'Cove Kite Shop', sub: 'Customer', to: '/customers/1' });
    expect(engineSearchRow(hit({ type: 'account', title: '1000 Checking', subtitle: 'bank' })).group).toBe(
      'Accounts',
    );
  });
});
