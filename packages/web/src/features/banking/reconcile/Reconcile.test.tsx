import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSource } from '@/mocks/api';
import type { ReconciliationDetail } from '@/data/banking/types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetMockBanking } from '@/mocks/banking';
import { ReconcileHistoryPage } from './ReconcileHistoryPage';
import { ReconcileReportPage } from './ReconcileReportPage';
import { ReconcileScreen } from './ReconcileScreen';
import { ReconcileStartPage } from './ReconcileStartPage';
import { renderAt } from './test-router';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const pages = {
  '/reconcile': ReconcileStartPage,
  '/reconcile/history': ReconcileHistoryPage,
  '/reconcile/$id': ReconcileScreen,
  '/reconcile/$id/report': ReconcileReportPage,
};

describe('Reconcile', () => {
  beforeEach(() => resetMockBanking());

  it('starts, ticks rows until the difference is 0, finishes and shows the report', async () => {
    const user = userEvent.setup();
    renderAt('/reconcile?accountId=ba1', pages);

    expect(await screen.findByText('10/31/2026')).toBeInTheDocument();
    expect(screen.getByText('$39,500.00')).toBeInTheDocument();
    expect(screen.getByLabelText('Statement start date')).toHaveValue('2026-11-01');

    await user.click(screen.getByRole('button', { name: 'Begin reconciliation' }));
    expect(await screen.findByText('Enter the ending balance from your statement.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Ending date'), { target: { value: '2026-12-31' } });
    await user.type(screen.getByLabelText('Ending balance'), '39,761.00');
    await user.click(screen.getByRole('button', { name: 'Begin reconciliation' }));

    const table = await screen.findByRole('table', { name: 'Transactions to reconcile' });
    expect(screen.getByTestId('cleared-balance')).toHaveTextContent('$39,500.00');
    expect(screen.getByTestId('difference')).toHaveTextContent('$261.00');
    const finish = screen.getByRole('button', { name: 'Finish now' });
    expect(finish).toBeDisabled();
    expect(within(table).getAllByText('Bank feed')).toHaveLength(2);

    const boxes = within(table).getAllByRole('checkbox', { name: /^Cleared:/ });
    await user.click(boxes[0]!);
    expect(screen.getByTestId('difference')).not.toHaveTextContent('$0.00');
    await user.click(boxes[1]!);
    expect(screen.getByTestId('cleared-balance')).toHaveTextContent('$39,761.00');
    expect(screen.getByTestId('difference')).toHaveTextContent('$0.00');
    expect(finish).toBeEnabled();

    await user.click(finish);
    expect(await screen.findByText('Business Checking, Period Ending 12/31/2026')).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(summary).toHaveTextContent('Withdrawals cleared (1)');
    expect(summary).toHaveTextContent('Deposits cleared (1)');
    expect(summary).toHaveTextContent('$39,761.00');
  });

  it('reconciles a card by the amount owed', async () => {
    const user = userEvent.setup();
    renderAt('/reconcile?accountId=cc1', pages);
    await user.type(await screen.findByLabelText('Interest or fees charged'), '25.00');
    expect(screen.getByText('Enter the amount you owe as a positive number.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Interest earned')).not.toBeInTheDocument();
    const account = screen.getByLabelText<HTMLSelectElement>('Interest or fees charged account');
    await waitFor(() => expect(account.options.length).toBeGreaterThan(1));
    await user.selectOptions(account, account.options[1]!);
    await user.type(screen.getByLabelText('Ending balance'), '25.00');
    await user.click(screen.getByRole('button', { name: 'Begin reconciliation' }));

    await screen.findByRole('table', { name: 'Transactions to reconcile' });
    expect(screen.getByRole('tab', { name: 'Charges' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Payments and credits' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByTestId('cleared-balance')).toHaveTextContent('$25.00');
    expect(screen.getByTestId('difference')).toHaveTextContent('$0.00');
    await user.click(screen.getByRole('button', { name: 'Finish now' }));
    const summary = await screen.findByRole('region', { name: 'Summary' });
    expect(summary).toHaveTextContent('Charges cleared (1)$25.00');
    expect(summary).toHaveTextContent('Payments and credits cleared (0)');
  });

  it('keeps the tick of an edited transaction and says when its amount changed', async () => {
    const user = userEvent.setup();
    const { client } = renderAt('/reconcile?accountId=ba1', pages);
    fireEvent.change(await screen.findByLabelText('Ending date'), { target: { value: '2026-12-31' } });
    await user.type(screen.getByLabelText('Ending balance'), '39,761.00');
    await user.click(screen.getByRole('button', { name: 'Begin reconciliation' }));
    await screen.findByRole('table', { name: 'Transactions to reconcile' });
    await user.click(screen.getAllByRole('checkbox', { name: /^Cleared:/ })[0]!);

    /** The first row comes back with a new ledger row id, as after an edit. */
    const edit = (rowId: string, extra: number) =>
      act(() =>
        client.setQueriesData<ReconciliationDetail>({ queryKey: ['banking'] }, (d) =>
          d && 'rows' in d
            ? {
                ...d,
                rows: d.rows.map((r, i) =>
                  i ? r : { ...r, key: rowId, accountTransactionId: rowId, deposit: r.deposit + extra },
                ),
              }
            : d,
        ),
      );
    edit('new-1', 0);
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: /^Cleared:/ })[0]).toBeChecked());
    expect(screen.queryByText(/A transaction you ticked/)).not.toBeInTheDocument();
    edit('new-2', 100);
    expect(await screen.findByText(/A transaction you ticked was changed or removed/)).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox', { name: /^Cleared:/ })[0]).toBeChecked();
  });

  it('select all clears every row and the summary follows', async () => {
    const user = userEvent.setup();
    renderAt('/reconcile?accountId=ba1', pages);
    await screen.findByText('10/31/2026');
    fireEvent.change(screen.getByLabelText('Ending date'), { target: { value: '2026-12-31' } });
    await user.type(screen.getByLabelText('Ending balance'), '39761');
    await user.click(screen.getByRole('button', { name: 'Begin reconciliation' }));
    await screen.findByRole('table', { name: 'Transactions to reconcile' });
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByTestId('difference')).toHaveTextContent('$0.00');
  });

  it('lists the seeded reconciliation in history and undoes it after confirming', async () => {
    const user = userEvent.setup();
    renderAt('/reconcile/history?accountId=ba1', pages);
    const table = await screen.findByRole('table', { name: 'Reconciliations' });
    const row = (await within(table).findByText('10/31/2026')).closest('tr')!;
    expect(row).toHaveTextContent('11/04/2026');
    expect(row).toHaveTextContent('39,500.00');
    expect(row).toHaveTextContent('Reconciled');
    expect(within(row).getByRole('link', { name: /View report/ })).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: /Undo reconciliation/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Undo this reconciliation?' });
    await user.click(within(dialog).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(row).toHaveTextContent('Undone'));
  });

  describe('account picker', () => {
    afterEach(() => vi.restoreAllMocks());

    it('shows an error with Retry, not a spinner, when the chart of accounts fails to load', async () => {
      const spy = vi.spyOn(mockSource, 'accounts').mockRejectedValueOnce(new Error('Chart down'));
      renderAt('/reconcile', pages);
      expect(await screen.findByText(/Chart down/)).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: /retry|try again/i }));
      await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(1));
      expect(await screen.findByLabelText('Account')).toBeInTheDocument();
    });

    it('does not offer Undeposited Funds (identified by slug) to reconcile', async () => {
      const chart = await mockSource.accounts();
      vi.spyOn(mockSource, 'accounts').mockResolvedValue([
        ...chart.filter((a) => a.id !== 'ba2'),
        { ...chart[0]!, id: 'ba2', name: 'Renamed clearing', slug: 'undeposited-funds' },
      ]);
      renderAt('/reconcile?accountId=ba1', pages);
      const select = await screen.findByLabelText('Account');
      await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(0));
      const names = within(select)
        .getAllByRole('option')
        .map((o) => o.textContent);
      expect(names).toContain('Business Checking');
      expect(names).not.toContain('Business Savings');
    });
  });
});
