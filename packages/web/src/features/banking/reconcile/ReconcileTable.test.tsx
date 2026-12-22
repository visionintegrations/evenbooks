import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { ReconcileRow } from '@/data/banking/types';
import { ReconcileTable } from './ReconcileTable';

const row = (over: Partial<ReconcileRow>): ReconcileRow => ({
  key: 'k',
  referenceType: 'Bill',
  referenceId: '1',
  index: 0,
  accountTransactionId: null,
  date: '2026-11-05',
  type: 'Payment',
  refNo: '10',
  memo: '',
  payee: null,
  payment: 5000,
  deposit: 0,
  checked: false,
  fromFeed: false,
  ...over,
});

const renderRows = (rows: ReconcileRow[]) =>
  render(
    <ReconcileTable
      accountType="bank"
      rows={rows}
      checked={new Set()}
      onToggle={() => {}}
      onToggleAll={() => {}}
    />,
  );

describe('<ReconcileTable /> payee', () => {
  it('shows the payee with the memo still visible', () => {
    renderRows([row({ key: 'a', payee: 'Granite Peak Paper', memo: 'Invoice 77' })]);
    const cell = screen.getByText('Granite Peak Paper').closest('td')!;
    expect(cell).toHaveTextContent('Granite Peak Paper');
    expect(cell).toHaveTextContent('Invoice 77');
  });

  it('shows just the payee when there is no memo', () => {
    renderRows([row({ key: 'a', payee: 'Harbor Light Bakery' })]);
    expect(screen.getByText('Harbor Light Bakery').closest('td')!.textContent).toBe('Harbor Light Bakery');
  });

  it('shows only the memo when there is no payee', () => {
    renderRows([row({ key: 'b', memo: 'Transfer to savings' })]);
    const cell = within(screen.getByRole('table')).getByText('Transfer to savings').closest('td')!;
    expect(cell.textContent).toBe('Transfer to savings');
  });
});
