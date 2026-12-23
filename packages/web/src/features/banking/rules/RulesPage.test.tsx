import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetMockBanking } from '@/mocks/banking';
import { renderAt } from '../reconcile/test-router';
import { RulesPage } from './RulesPage';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const Banking = () => <p>Bank transactions</p>;
const renderRules = () => renderAt('/rules', { '/rules': RulesPage, '/banking': Banking });

describe('<RulesPage />', () => {
  beforeEach(() => resetMockBanking());

  it('lists the seeded rules in priority order with their summaries', async () => {
    renderRules();
    const table = await screen.findByRole('table', { name: 'Bank rules' });
    // The second header row holds the column filters.
    const rows = (await within(table).findAllByRole('row')).slice(1);
    expect(rows[1]).toHaveTextContent('Fuel stations');
    expect(rows[1]).toHaveTextContent('All bank accounts');
    expect(rows[1]).toHaveTextContent('Description contains "FUEL"');
    await waitFor(() => expect(rows[1]).toHaveTextContent('Assign: Fuel'));
    expect(rows[2]).toHaveTextContent('Bank fees');
    expect(rows[2]).toHaveTextContent('Business Checking');
    expect(rows[2]).toHaveTextContent('Yes');
  });

  it('validates a new rule, tests it and saves it into the list', async () => {
    const user = userEvent.setup();
    renderRules();
    await screen.findByRole('table', { name: 'Bank rules' });
    await user.click(screen.getByRole('button', { name: 'New rule' }));
    const form = await screen.findByRole('form', { name: 'Rule' });

    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText('Give the rule a name.')).toBeInTheDocument();
    expect(within(form).getByText('Add at least one condition with a value.')).toBeInTheDocument();
    expect(within(form).getByText('Choose a category.')).toBeInTheDocument();

    await user.type(within(form).getByLabelText('Rule name'), 'Customer deposits');
    await user.selectOptions(within(form).getByLabelText('Money in or out'), 'in');
    await user.type(within(form).getByLabelText('Condition 1 value'), 'DEPOSIT');
    await user.click(within(form).getByRole('button', { name: 'Test rule' }));
    expect(
      await within(form).findByText('This rule applies to 2 transactions for review.'),
    ).toBeInTheDocument();

    await user.selectOptions(within(form).getByLabelText('Category'), 'Event services');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('form', { name: 'Rule' })).not.toBeInTheDocument());
    const table = screen.getByRole('table', { name: 'Bank rules' });
    const row = (await within(table).findByText('Customer deposits')).closest('tr')!;
    expect(row).toHaveTextContent('Money in');
    expect(row).toHaveTextContent('Assign: Event services');
  });

  it('requires split percentages to add up to 100', async () => {
    const user = userEvent.setup();
    renderRules();
    await screen.findByRole('table', { name: 'Bank rules' });
    await user.click(screen.getByRole('button', { name: 'New rule' }));
    const form = await screen.findByRole('form', { name: 'Rule' });
    await user.type(within(form).getByLabelText('Rule name'), 'Shared fuel');
    await user.type(within(form).getByLabelText('Condition 1 value'), 'FUEL');
    await user.selectOptions(within(form).getByLabelText('Transaction type'), 'percent');
    await user.type(within(form).getByLabelText('Split 1 percentage'), '60');
    await user.type(within(form).getByLabelText('Split 2 percentage'), '30');
    await user.selectOptions(within(form).getByLabelText('Split 1 category'), 'Vehicle:Fuel');
    await user.selectOptions(within(form).getByLabelText('Split 2 category'), 'Office supplies');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText('The percentages must add up to 100%.')).toBeInTheDocument();

    await user.clear(within(form).getByLabelText('Split 2 percentage'));
    await user.type(within(form).getByLabelText('Split 2 percentage'), '40');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    const table = await screen.findByRole('table', { name: 'Bank rules' });
    const row = (await within(table).findByText('Shared fuel')).closest('tr')!;
    expect(row).toHaveTextContent('Split 2 ways');
  });

  it('deletes a rule after confirming', async () => {
    const user = userEvent.setup();
    renderRules();
    await screen.findByText('Bank fees');
    await user.click(screen.getByRole('button', { name: 'Delete Bank fees' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete rule?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Bank fees')).not.toBeInTheDocument());
    expect(screen.getByText('Fuel stations')).toBeInTheDocument();
  });
});
