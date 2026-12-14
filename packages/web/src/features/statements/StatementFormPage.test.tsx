import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BalanceStatus, StatementParams, StatementRecipient } from '@/data/sales-docs';
import { renderRoute } from '@/test/render-route';
import { StatementFormPage } from './StatementFormPage';

const statementRecipients = vi.fn<(p: StatementParams, s: BalanceStatus) => Promise<StatementRecipient[]>>();
const saveStatements = vi.fn<(p: StatementParams, ids: string[]) => Promise<{ id: string }[]>>();

vi.mock('@/data/sales-docs', () => ({
  sds: () => ({
    statementRecipients: async (p: StatementParams, s: BalanceStatus) => statementRecipients(p, s),
    saveStatements: async (p: StatementParams, ids: string[]) => saveStatements(p, ids),
  }),
}));

const ROWS: StatementRecipient[] = [
  { customerId: 'c1', name: 'First Customer', email: 'first@example.com', balance: 12000, overdue: false },
  { customerId: 'c2', name: 'Zero Customer', email: '', balance: 0, overdue: false },
];

const renderForm = (url = '/statements/new') =>
  renderRoute(() => <StatementFormPage />, { routePath: '/statements/new', url });

describe('<StatementFormPage />', () => {
  beforeEach(() => {
    statementRecipients.mockReset().mockResolvedValue(ROWS);
    saveStatements.mockReset().mockResolvedValue([{ id: 's1' }]);
  });

  it('loads open balances and ticks only customers with a balance', async () => {
    renderForm();
    expect(await screen.findByText('First Customer')).toBeInTheDocument();
    expect(statementRecipients).toHaveBeenCalledWith(
      expect.objectContaining({ statementType: 'balance_forward' }),
      'open',
    );
    expect(screen.getByRole('checkbox', { name: 'Select First Customer' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Zero Customer' })).not.toBeChecked();
    expect(screen.getByText('1 of 2 selected')).toBeInTheDocument();
  });

  it('hides the date range for open item statements and rejects a reversed range', async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByText('First Customer');
    await user.clear(screen.getByLabelText('Start date'));
    await user.type(screen.getByLabelText('Start date'), '2099-01-01');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The start date is after the end date.');

    expect(screen.getByRole('option', { name: 'Open items, past year' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Statement type'), 'open_item');
    expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(statementRecipients).toHaveBeenLastCalledWith(
        { statementType: 'open_item', statementDate: expect.any(String) },
        'open',
      ),
    );
  });

  it('opened from a customer, lists all balances and ticks only that customer', async () => {
    renderForm('/statements/new?customerId=c2');
    expect(await screen.findByText('Zero Customer')).toBeInTheDocument();
    expect(statementRecipients).toHaveBeenCalledWith(expect.anything(), 'all');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Select Zero Customer' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Select First Customer' })).not.toBeChecked();
  });

  it('saves the ticked customers', async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByText('First Customer');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(saveStatements).toHaveBeenCalledWith(expect.anything(), ['c1']));
  });

  it('asks for a customer before Print or Preview', async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByText('First Customer');
    await user.click(screen.getByRole('checkbox', { name: 'Select all customers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all customers' }));
    await user.click(screen.getByRole('button', { name: 'Print or Preview' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Select at least one customer.');
  });
});
