import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as Adj from '@/data/inventory-adjustments';
import type { InventoryAdjustmentInput } from '@/data/inventory-adjustments';
import type { Account, Item } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { renderRoute } from '@/test/render-route';
import { InventoryAdjustmentFormPage } from './InventoryAdjustmentFormPage';

const create = vi.fn<(input: InventoryAdjustmentInput, key: string) => void>();
let refusal: (() => Error) | null = null;
vi.mock('@/data/inventory-adjustments', async (importOriginal) => {
  const real = await importOriginal<typeof Adj>();
  return {
    ...real,
    iads: () => ({
      ...real.sampleAdjustments,
      create: (input: InventoryAdjustmentInput, key: string) => {
        create(input, key);
        return refusal ? Promise.reject(refusal()) : Promise.resolve({ ids: ['9'] });
      },
    }),
  };
});

const item = (id: string, name: string, qtyOnHand: number, cost: number | null): Item =>
  ({
    id,
    name,
    sku: '',
    type: 'inventory',
    active: true,
    salesDescription: '',
    purchaseDescription: `${name} desc`,
    cost,
    qtyOnHand,
  }) as Item;
vi.mock('@/data/queries', () => ({
  q: {
    items: () => ({
      queryKey: ['items'],
      queryFn: async () => [item('1', 'Shelf bracket', 10, 500), item('2', 'Door hinge', 0, null)],
    }),
    accounts: () => ({
      queryKey: ['accounts'],
      queryFn: async () =>
        [
          { id: '50', name: 'Cost of Goods Sold', accountType: 'cost-of-goods-sold', active: true },
          { id: '51', name: 'Inventory Shrinkage', accountType: 'cost-of-goods-sold', active: true },
        ] as Account[],
    }),
  },
}));

describe('<InventoryAdjustmentFormPage /> (M8 P8)', () => {
  beforeEach(() => {
    create.mockReset();
    refusal = null;
  });

  it('prefills the product from the Products row, syncs new qty and change, and posts one transaction', async () => {
    const user = userEvent.setup();
    const { router } = renderRoute(() => <InventoryAdjustmentFormPage />, {
      routePath: '/inventory-adjustments/new',
      url: '/inventory-adjustments/new?itemId=1',
    });
    expect(await screen.findByTestId('on-hand-1')).toHaveTextContent('10');
    expect(screen.getByLabelText('Inventory adjustment account')).toHaveValue('Inventory Shrinkage');
    fireEvent.change(screen.getByLabelText('New qty, line 1'), { target: { value: '7' } });
    expect(screen.getByLabelText('Change in qty, line 1')).toHaveValue('-3');
    fireEvent.change(screen.getByLabelText('Change in qty, line 1'), { target: { value: '4' } });
    expect(screen.getByLabelText('New qty, line 1')).toHaveValue('14');
    // An increase asks for the unit cost, prefilled with the purchase cost.
    expect(screen.getByLabelText('Unit cost, line 1')).toHaveValue('5.00');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]![0]).toMatchObject({
      adjustmentAccountId: '51',
      lines: [{ itemId: '1', quantityChange: 4, unitCost: 500 }],
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/inventory-adjustments/9'));
  });

  it('blocks a decrease below zero before saving, and shows the engine refusal on the line', async () => {
    const user = userEvent.setup();
    renderRoute(() => <InventoryAdjustmentFormPage />, {
      routePath: '/inventory-adjustments/new',
      url: '/inventory-adjustments/new?itemId=1',
    });
    fireEvent.change(await screen.findByLabelText('Change in qty, line 1'), { target: { value: '-11' } });
    // A decrease posts at the engine's average cost: the total is only an estimate.
    expect(screen.getByText('Change in value (estimated)')).toBeInTheDocument();
    expect(screen.queryByLabelText('Description, line 1')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByTestId('line-error-1')).toHaveTextContent(/below zero/);
    expect(create).not.toHaveBeenCalled();

    // Someone sold stock meanwhile: the engine refuses under its row lock.
    refusal = () =>
      new ApiError(
        'The adjustment would make quantity on hand go below zero.',
        422,
        ['INVENTORY_QTY_BELOW_ZERO'],
        {},
        {
          INVENTORY_QTY_BELOW_ZERO: [{ item_id: 1, quantity_on_hand: 2, quantity_change: -5 }],
        },
      );
    fireEvent.change(screen.getByLabelText('Change in qty, line 1'), { target: { value: '-5' } });
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByTestId('line-error-1')).toHaveTextContent('Only 2 on hand');
  });
});
