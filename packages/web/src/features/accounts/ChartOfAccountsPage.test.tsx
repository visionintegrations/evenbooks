import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ChartOfAccountsPage } from './ChartOfAccountsPage';

describe('<ChartOfAccountsPage /> opened by id (M8 P6 search)', () => {
  it('opens the account and drops the id from the URL when the form closes', async () => {
    const account = (await mockSource.accounts())[0]!;
    const user = userEvent.setup();
    const { router } = renderRoute(() => <ChartOfAccountsPage />, {
      routePath: '/chart-of-accounts/$id',
      url: `/chart-of-accounts/${account.id}`,
    });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/chart-of-accounts'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // The same search result again (same /:id) opens the form again.
    await router.navigate({ to: `/chart-of-accounts/${account.id}` });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('<ChartOfAccountsPage /> account status', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows a Status column and filters by it', async () => {
    const accounts = (await mockSource.accounts()).slice(0, 2);
    vi.spyOn(mockSource, 'accounts').mockResolvedValue([
      { ...accounts[0]!, name: 'Open account', parentId: null, active: true },
      { ...accounts[1]!, name: 'Closed account', parentId: null, active: false },
    ]);
    const user = userEvent.setup();
    renderRoute(() => <ChartOfAccountsPage />);
    const table = await screen.findByRole('table', { name: 'Chart of accounts' });
    const row = (name: string) => within(table).queryByText(name)?.closest('tr') ?? null;
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeInTheDocument();

    const status = screen.getByLabelText('Status');
    expect(screen.getByText('Status', { selector: 'label' })).toBeVisible();
    expect(within(row('Open account')!).getByText('Active')).toBeInTheDocument();
    expect(row('Closed account')).toBeNull();

    await user.selectOptions(status, 'All');
    expect(within(row('Open account')!).getByText('Active')).toBeInTheDocument();
    expect(within(row('Closed account')!).getByText('Inactive')).toBeInTheDocument();

    await user.selectOptions(status, 'Inactive');
    expect(row('Open account')).toBeNull();
    expect(row('Closed account')).not.toBeNull();
  });
});

describe('<ChartOfAccountsPage /> column sort and filters', () => {
  afterEach(() => vi.restoreAllMocks());

  const names = () =>
    within(screen.getByRole('table', { name: 'Chart of accounts' }))
      .getAllByRole('row')
      .filter((r) => r.closest('tbody'))
      .map((r) => r.querySelector('td')!.textContent);

  it('keeps the tree until filtered or sorted, then shows full names', async () => {
    const [first] = await mockSource.accounts();
    const account = (id: string, name: string, parentId: string | null) => ({
      ...first!,
      id,
      name,
      code: '',
      parentId,
      accountType: 'expense',
      active: true,
    });
    vi.spyOn(mockSource, 'accounts').mockResolvedValue([
      account('1', 'Vehicle', null),
      account('2', 'Fuel', '1'),
      account('3', 'Advertising', null),
    ]);
    const user = userEvent.setup();
    renderRoute(() => <ChartOfAccountsPage />);
    await screen.findByRole('table', { name: 'Chart of accounts' });
    expect(names()).toEqual(['Advertising', 'Vehicle', 'Fuel']);

    await user.type(screen.getByLabelText('Filter Name'), 'fuel');
    expect(names()).toEqual(['Vehicle:Fuel']);
    // The parent's name finds its sub-accounts too.
    await user.clear(screen.getByLabelText('Filter Name'));
    await user.type(screen.getByLabelText('Filter Name'), 'vehicle:');
    expect(names()).toEqual(['Vehicle:Fuel']);
    await user.clear(screen.getByLabelText('Filter Name'));
    expect(names()).toEqual(['Advertising', 'Vehicle', 'Fuel']);

    await user.click(screen.getByRole('button', { name: 'Name' }));
    expect(names()).toEqual(['Advertising', 'Vehicle', 'Vehicle:Fuel']);
  });
});
