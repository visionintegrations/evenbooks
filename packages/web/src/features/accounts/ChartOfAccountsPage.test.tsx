import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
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
