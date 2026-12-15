import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ProductsPage } from './ProductsPage';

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
  });
});
