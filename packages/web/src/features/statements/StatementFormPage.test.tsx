import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BalanceStatus, StatementParams, StatementRecipient } from '@/data/sales-docs';
import type * as SendModule from '@/data/send';
import { ApiError } from '@/lib/api/errors';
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

const sendStatement = vi.fn<(id: string) => Promise<{ sent: boolean; to: string[] }>>();
vi.mock('@/data/send', async (importOriginal) => {
  const real = await importOriginal<typeof SendModule>();
  return {
    ...real,
    sendApi: { ...real.sendApi, sendStatement: async (id: string) => sendStatement(id) },
    sendQueries: {
      ...real.sendQueries,
      mailConfigured: () => ({ queryKey: ['send', 'mail-configured'], queryFn: async () => true }),
    },
  };
});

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

  it('after a partial send failure leaves only the unsent customers ticked, so a retry mails nobody twice', async () => {
    statementRecipients.mockResolvedValue([
      ...ROWS,
      { customerId: 'c3', name: 'Third Customer', email: 'third@example.com', balance: 500, overdue: false },
    ]);
    sendStatement.mockReset().mockImplementation(async (id) => {
      if (id === 'c3') throw new Error('Mail server refused');
      return { sent: true, to: [] };
    });
    const user = userEvent.setup();
    renderForm();
    await screen.findByText('Third Customer');
    await user.click(screen.getByRole('button', { name: 'Save and send' }));
    await user.click(await screen.findByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Not sent: Third Customer/));
    expect(sendStatement.mock.calls.map(([id]) => id)).toEqual(['c1', 'c3']);
    expect(screen.getByRole('checkbox', { name: 'Select First Customer' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Third Customer' })).toBeChecked();
  });

  const sendTo = async (rows: StatementRecipient[]) => {
    statementRecipients.mockResolvedValue(rows);
    const user = userEvent.setup();
    renderForm();
    await screen.findByText(rows[0]!.name);
    await user.click(screen.getByRole('button', { name: 'Save and send' }));
    await user.click(await screen.findByRole('button', { name: 'Send' }));
  };
  const row = (customerId: string, name: string, email: string): StatementRecipient => ({
    customerId,
    name,
    email,
    balance: 100,
    overdue: false,
  });

  it('treats a bad address or a per-customer error on the first customer as that customer only', async () => {
    sendStatement.mockReset().mockImplementation(async (id) => {
      if (id === 'b') throw new ApiError('Check the address.', 422, ['MAIL_RECIPIENT_INVALID']);
      return { sent: true, to: [] };
    });
    await sendTo([
      row('a', 'Alpha', 'not-an-address'),
      row('b', 'Bravo', 'b@example.com'),
      row('c', 'Charlie', 'c@example.com'),
    ]);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Not sent: Alpha \(invalid email address not-an-address\); Bravo/,
      ),
    );
    expect(sendStatement.mock.calls.map(([id]) => id)).toEqual(['b', 'c']);
  });

  it('stops the batch when the mail server refuses (502)', async () => {
    sendStatement.mockReset().mockImplementation(async (id) => {
      if (id === 'b') throw new ApiError('The email could not be sent.', 502, ['MAIL_SEND_FAILED']);
      return { sent: true, to: [] };
    });
    await sendTo([
      row('a', 'Alpha', 'a@example.com'),
      row('b', 'Bravo', 'b@example.com'),
      row('c', 'Charlie', 'c@example.com'),
    ]);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Not sent: Bravo .*; Charlie/));
    expect(sendStatement.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).not.toBeChecked();
  });
});
