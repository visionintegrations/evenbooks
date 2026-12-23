import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AllListsPage } from '@/features/info/AllListsPage';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { JournalEntriesPage } from './JournalEntriesPage';

const open = () => renderRoute(() => <JournalEntriesPage />, { routePath: '/journal-entries' });
const viewOnly = () =>
  vi.spyOn(mockSource, 'abilities').mockResolvedValue([{ subject: 'ManualJournal', action: 'View' }]);

describe('JournalEntriesPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists entries with number, memo, amount and status, and opens one on a row click', async () => {
    const { router } = open();
    const table = await screen.findByRole('table', { name: 'Journal entries' });
    const row = within(table).getByText('Office supplies paid by card').closest('tr')!;
    expect(row).toHaveTextContent('$184.50');
    expect(row).toHaveTextContent('Posted');
    await userEvent.click(row);
    expect(router.state.location.pathname).toBe('/journal-entries/je2');
  });

  it('marks a draft', async () => {
    const [first] = await mockSource.journals();
    vi.spyOn(mockSource, 'journals').mockResolvedValue([{ ...first!, published: false }]);
    open();
    const table = await screen.findByRole('table', { name: 'Journal entries' });
    expect(within(table).getByRole('cell', { name: 'Draft' })).toBeInTheDocument();
  });

  it('offers a new entry to a role that may create one', async () => {
    const { router } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'New journal entry' }));
    expect(router.state.location.pathname).toBe('/journal-entries/new');
  });

  it('hides the button from a role that may only view', async () => {
    viewOnly();
    open();
    await screen.findByRole('table', { name: 'Journal entries' });
    expect(screen.queryByRole('button', { name: 'New journal entry' })).not.toBeInTheDocument();
  });

  it('says when there are no entries', async () => {
    vi.spyOn(mockSource, 'journals').mockResolvedValue([]);
    open();
    expect(await screen.findByText('No journal entries yet')).toBeInTheDocument();
  });

  it('offers a retry when the list cannot be loaded', async () => {
    vi.spyOn(mockSource, 'journals').mockRejectedValue(new Error('boom'));
    open();
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeInTheDocument();
  });

  it('is linked from All lists for a role that may view journals, and not otherwise', async () => {
    const lists = () => renderRoute(() => <AllListsPage />, { routePath: '/lists' });
    const shown = lists();
    expect(await screen.findByRole('link', { name: 'Journal entries' })).toBeInTheDocument();
    shown.unmount();
    vi.spyOn(mockSource, 'abilities').mockResolvedValue([]);
    lists();
    await screen.findByRole('link', { name: 'Vendors' });
    expect(screen.queryByRole('link', { name: 'Journal entries' })).not.toBeInTheDocument();
  });
});
