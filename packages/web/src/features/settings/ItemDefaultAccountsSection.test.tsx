import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { mockSource, resetMockState } from '@/mocks/api';
import { ProductsSettingsSection } from './ItemDefaultAccountsSection';
import { SettingsEditProvider } from './SettingsSection';

function Section() {
  const prefs = useQuery(q.preferences());
  if (!prefs.data) return <p>Loading</p>;
  return <ProductsSettingsSection p={prefs.data} />;
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsEditProvider>
          <Section />
        </SettingsEditProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('Settings → Sales → Products and services default accounts (G39) on sample data', () => {
  beforeEach(() => resetMockState());

  it('reads unset defaults as automatic, then saves only the changed accounts', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'savePreferences');
    renderSection();
    const region = await screen.findByRole('region', { name: 'Products and services' });
    expect(within(region).getAllByText('Chosen automatically')).toHaveLength(3);

    await user.click(await screen.findByRole('button', { name: 'Edit Products and services' }));
    const income = await screen.findByLabelText('Default income account for products');
    // Each picker lists only the account types the item form offers for that field.
    const options = (el: HTMLElement) =>
      within(el)
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(options(income)).toEqual(['Choose automatically', 'Event services']);
    const cost = screen.getByLabelText('Default cost account for inventory items');
    expect(options(cost)).toContain('Linen rental');
    expect(options(cost)).not.toContain('Event services');
    const stock = screen.getByLabelText('Default inventory asset account');
    expect(options(stock)).toEqual(['Choose automatically', 'Inventory Asset']);

    await user.selectOptions(income, 'Event services');
    await user.selectOptions(cost, 'Linen rental');
    await user.click(screen.getByRole('button', { name: 'Save', exact: true }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ itemIncomeAccountId: 'inc1', itemCostAccountId: 'exp5' }),
    );
    expect(await within(region).findByText('Event services')).toBeInTheDocument();
    expect(within(region).getByText('Linen rental')).toBeInTheDocument();
    expect(await mockSource.preferences()).toMatchObject({
      itemIncomeAccountId: 'inc1',
      itemCostAccountId: 'exp5',
      itemInventoryAccountId: null,
    });
  });
});
