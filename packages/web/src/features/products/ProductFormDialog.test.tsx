import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { customFieldsSample } from '@/features/custom-fields/mocks';
import type { Item, ItemInput } from '@/data/types';
import { ProductFormDialog } from './ProductFormDialog';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const saveItem = vi.fn<(id: string | null, input: ItemInput) => Promise<Item>>();

vi.mock('@/data/source', async () => {
  const { mockSource } = await import('@/mocks/api');
  return {
    isSampleData: () => true,
    ds: () => ({ ...mockSource, saveItem: (id: string | null, input: ItemInput) => saveItem(id, input) }),
  };
});

describe('<ProductFormDialog /> custom fields', () => {
  beforeAll(async () => {
    await customFieldsSample.create({
      name: 'Bin',
      dataType: 'text',
      options: [],
      targets: [{ entityType: 'Item', printOnForm: false }],
    });
  });

  it('stays open on the saved item with the typed values when the custom field save fails', async () => {
    saveItem.mockImplementation(async () => ({ id: '701' }) as Item);
    vi.spyOn(customFieldsSample, 'putValues').mockRejectedValueOnce(new Error('Server down'));
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <ProductFormDialog open onOpenChange={onOpenChange} item={null} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByText('Service'));
    await user.type(screen.getByLabelText('Name'), 'Install');
    await user.type(await screen.findByLabelText('Bin'), 'A-12');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Custom fields were not saved: Server down');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('Bin')).toHaveValue('A-12');

    // Saving again updates the item just created instead of creating a second one.
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(saveItem).toHaveBeenCalledTimes(2);
    expect(saveItem.mock.calls[1]![0]).toBe('701');
  });
});

describe('<ProductFormDialog /> default accounts (G39)', () => {
  const openNew = async (type: string) => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <ProductFormDialog open onOpenChange={vi.fn()} item={null} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByText(type));
    await screen.findByLabelText('Name');
  };
  const selected = (id: string) => (document.getElementById(id) as HTMLSelectElement).value;

  it('a new inventory item starts with the accounts saved in Settings', async () => {
    const { mockSource } = await import('@/mocks/api');
    await mockSource.savePreferences({ itemCostAccountId: 'exp2', itemInventoryAccountId: 'inv1' });
    await openNew('Inventory');
    await waitFor(() => expect(selected('item-expense')).toBe('exp2'));
    expect(selected('item-inv-account')).toBe('inv1');
    expect(selected('item-income')).toBe('inc1');
  });

  it('falls back to the automatic accounts when the saved one is not usable', async () => {
    const { mockSource } = await import('@/mocks/api');
    // A bank account cannot be an item cost account.
    await mockSource.savePreferences({ itemCostAccountId: 'ba1', itemInventoryAccountId: null });
    await openNew('Inventory');
    await waitFor(() => expect(selected('item-expense')).toBe('exp5'));
    expect(selected('item-inv-account')).toBe('inv1');
  });
});
