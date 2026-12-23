import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LIST_LIMIT } from '@/data/types';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ProductsPage } from './ProductsPage';

afterEach(() => vi.restoreAllMocks());

describe('<ProductsPage /> opened by id (M8 P6 search)', () => {
  it('opens the product and drops the id from the URL when the form closes', async () => {
    const item = (await mockSource.items())[0]!;
    const user = userEvent.setup();
    const { router } = renderRoute(() => <ProductsPage />, {
      routePath: '/products/$id',
      url: `/products/${item.id}`,
    });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/products'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // The same search result again (same /:id) opens the form again.
    await router.navigate({ to: `/products/${item.id}` });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('<ProductsPage /> column sort and filters', () => {
  const names = () =>
    within(screen.getByRole('table', { name: 'Products and services' }))
      .getAllByRole('row')
      .filter((r) => r.closest('tbody'))
      .map((r) => r.querySelector('td')!.textContent);

  it('filters and sorts from the headers', async () => {
    const [first] = await mockSource.items();
    const item = (name: string, salesPrice: number) => ({
      ...first!,
      id: name,
      name,
      active: true,
      sellable: true,
      salesPrice,
    });
    vi.spyOn(mockSource, 'items').mockResolvedValue([item('Alpha kit', 500), item('Beta kit', 9000)]);
    const user = userEvent.setup();
    renderRoute(() => <ProductsPage />);
    await screen.findByRole('table', { name: 'Products and services' });

    await user.type(screen.getByLabelText('Filter Name'), 'beta');
    expect(names()).toEqual(['Beta kit']);
    await user.clear(screen.getByLabelText('Filter Name'));
    // Money sorts largest first, then smallest first.
    const price = screen.getByRole('button', { name: 'Sales price' });
    await user.click(price);
    expect(names()).toEqual(['Beta kit', 'Alpha kit']);
    await user.click(price);
    expect(names()).toEqual(['Alpha kit', 'Beta kit']);
  });

  it('says when only the loaded products are filtered', async () => {
    const [first] = await mockSource.items();
    vi.spyOn(mockSource, 'items').mockResolvedValue(
      Array.from({ length: LIST_LIMIT }, (_, i) => ({ ...first!, id: String(i), active: true })),
    );
    renderRoute(() => <ProductsPage />);
    expect(await screen.findByRole('status', { name: 'Partial list' })).toHaveTextContent(
      '1,000 active products and services',
    );
  });
});
