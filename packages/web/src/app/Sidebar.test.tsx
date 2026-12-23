import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { HUBS } from './nav';
import { ShellStateProvider } from './shell-state';
import { Sidebar } from './Sidebar';

const open = () =>
  renderRoute(() => (
    <ShellStateProvider>
      <Sidebar />
    </ShellStateProvider>
  ));

describe('Sidebar journal entries link', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sits under Accounting after Chart of accounts', () => {
    const labels = HUBS.find((h) => h.id === 'accounting')!.links.map((l) => l.label);
    expect(labels.indexOf('Journal entries')).toBe(labels.indexOf('Chart of accounts') + 1);
  });

  it('shows for a role that may view journals', async () => {
    open();
    expect(await screen.findByRole('link', { name: 'Journal entries' })).toHaveAttribute(
      'href',
      '/journal-entries',
    );
  });

  it('is hidden from a role that may not', async () => {
    const abilities = vi.spyOn(mockSource, 'abilities').mockResolvedValue([]);
    open();
    await screen.findByRole('link', { name: 'Chart of accounts' });
    await vi.waitFor(() => expect(abilities).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Journal entries' })).not.toBeInTheDocument();
  });
});
