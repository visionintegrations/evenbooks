import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { JournalEntryEditPage } from './JournalEntryPage';

const open = () =>
  renderRoute(() => <JournalEntryEditPage />, {
    routePath: '/journal-entries/$id',
    url: '/journal-entries/je2',
  });
const asDraft = async () => {
  const entry = await mockSource.journal('je2');
  vi.spyOn(mockSource, 'journal').mockResolvedValue({ ...entry, published: false });
};
const note = 'This entry is a draft and isn’t in your books yet. Saving posts it.';

describe('JournalEntryEditPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says a draft is not in the books yet and that saving posts it', async () => {
    await asDraft();
    open();
    expect(await screen.findByText(note)).toBeInTheDocument();
  });

  it('does not offer to reverse a draft', async () => {
    await asDraft();
    open();
    await screen.findByRole('button', { name: 'Save and close' });
    expect(screen.queryByRole('button', { name: 'Reverse' })).not.toBeInTheDocument();
  });

  it('shows no draft note on a posted entry, and offers Reverse', async () => {
    open();
    expect(await screen.findByRole('button', { name: 'Reverse' })).toBeInTheDocument();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });
});
