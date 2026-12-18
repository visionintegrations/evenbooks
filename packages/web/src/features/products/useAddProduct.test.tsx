import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { Combobox } from '@/components/ui/combobox';
import type { Item, ItemInput, Product } from '@/data/types';
import { useAddProduct } from './useAddProduct';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const saveItem = vi.fn<(id: string | null, input: ItemInput) => Promise<Item>>();
vi.mock('@/data/source', async () => {
  const { mockSource } = await import('@/mocks/api');
  return { ds: () => ({ ...mockSource, saveItem: (id: string | null, i: ItemInput) => saveItem(id, i) }) };
});

/** A form with a picker with no products, an unrelated typed field, and a parent <form> that must not submit. */
function Harness({ onSubmit }: { onSubmit: () => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [picked, setPicked] = useState('');
  const { addNew, dialog } = useAddProduct(products, (_line, id) => setPicked(id));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <input aria-label="Memo" defaultValue="" />
      <Combobox
        ariaLabel="Product"
        options={products.map((p) => ({ value: p.id, label: p.name }))}
        value={picked}
        onChange={setPicked}
        onAddNew={addNew ? () => addNew(0) : undefined}
      />
      <button
        type="button"
        onClick={() =>
          setProducts([{ id: '701', name: 'Install', sku: '', description: '', rate: 0, taxable: false }])
        }
      >
        refresh products
      </button>
      {dialog}
    </form>
  );
}

describe('useAddProduct', () => {
  it('with no products the picker offers Add new; the item is made without leaving the form', async () => {
    saveItem.mockResolvedValue({ id: '701' } as Item);
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <Harness onSubmit={onSubmit} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText('Memo'), 'keep me');
    await user.click(screen.getByLabelText('Product'));
    expect(await screen.findByText(/Add new/)).toBeInTheDocument();
    await user.click(screen.getByText(/Add new/));
    await user.click(await screen.findByText('Service'));
    await user.type(screen.getByLabelText('Name'), 'Install');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(saveItem).toHaveBeenCalledTimes(1));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Memo')).toHaveValue('keep me');
    await user.click(await screen.findByRole('button', { name: 'refresh products' }));
    await waitFor(() => expect(screen.getByLabelText('Product')).toHaveValue('Install'));
  });
});
