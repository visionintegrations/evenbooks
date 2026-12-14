import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CategoryGrid, ItemGrid } from './PurchaseGrids';
import { newCategoryRow, newItemRow } from './purchase-lines';

const CUSTOMERS = [{ value: 'c1', label: 'Harbor Cafe' }];
const CLASSES = [{ id: 'k1', name: 'Retail' }];

const headers = (name: string) =>
  within(screen.getByRole('table', { name }))
    .getAllByRole('columnheader')
    .map((h) => h.textContent);

describe('billable columns on the purchase grids (M7-3b)', () => {
  it('puts Billable and Customer after Amount and before Class on both grids when billable is on', () => {
    render(
      <>
        <CategoryGrid
          rows={[newCategoryRow()]}
          onChange={() => {}}
          accounts={[]}
          classes={CLASSES}
          customers={CUSTOMERS}
        />
        <ItemGrid
          rows={[newItemRow()]}
          onChange={() => {}}
          products={[]}
          classes={CLASSES}
          customers={CUSTOMERS}
        />
      </>,
    );
    expect(headers('Category details')).toEqual([
      '#',
      'Category',
      'Description',
      'Amount',
      'Billable',
      'Customer',
      'Class',
      'Delete',
    ]);
    expect(headers('Item details')).toEqual([
      '#',
      'Product/Service',
      'Description',
      'Qty',
      'Rate',
      'Amount',
      'Billable',
      'Customer',
      'Class',
      'Delete',
    ]);
  });

  it('hides them when billable is off', () => {
    render(<CategoryGrid rows={[newCategoryRow()]} onChange={() => {}} accounts={[]} classes={null} />);
    expect(headers('Category details')).not.toContain('Billable');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('ticks Billable on a line', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const row = { ...newCategoryRow(), accountId: 'a1', amount: '10.00' };
    render(
      <CategoryGrid rows={[row]} onChange={onChange} accounts={[]} classes={null} customers={CUSTOMERS} />,
    );
    await user.click(screen.getByRole('checkbox', { name: 'Billable, line 1' }));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ billable: true })]);
  });

  it('choosing a customer ticks Billable', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ItemGrid
        rows={[{ ...newItemRow(), productId: 'p1' }, newItemRow()]}
        onChange={onChange}
        products={[]}
        classes={null}
        customers={CUSTOMERS}
      />,
    );
    await user.click(screen.getByRole('combobox', { name: 'Customer, item line 1' }));
    await user.click(await screen.findByRole('option', { name: /Harbor Cafe/ }));
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ customerId: 'c1', billable: true }),
      expect.anything(),
    ]);
  });
});
