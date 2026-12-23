import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { setSession } from '@/lib/auth/session';
import { RegisterPage } from './RegisterPage';
import type { RegisterData, RegisterRow } from './register-logic';

const data = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./register-data', () => ({
  registerQueries: {
    register: () => ({ queryKey: ['register-test'], queryFn: async () => data.current }),
  },
}));

const line = (id: string, date: string, payee: string, amount: number, balance: number): RegisterRow => ({
  id,
  date,
  type: 'Expense',
  refNo: '',
  payee,
  memo: '',
  account: 'Supplies',
  increase: amount > 0 ? amount : null,
  decrease: amount < 0 ? -amount : null,
  balance,
  link: null,
});

const register: RegisterData = {
  rows: [
    { ...line('a_opening', '', '', 0, 100000), memo: 'Beginning balance', type: '', opening: true },
    line('1', '2026-01-05', 'Northwind', -12500, 87500),
    line('2', '2026-02-07', 'Harbor', -4000, 83500),
  ],
  beginning: 100000,
  ending: 83500,
};

const lines = () => screen.queryAllByTestId('register-row');
const balances = () => lines().map((r) => r.querySelector('td:last-child')!.textContent);

async function open() {
  renderRoute(() => <RegisterPage />, { routePath: '/register/$accountId', url: '/register/7' });
  await screen.findByRole('table', { name: 'Register' });
}

describe('<RegisterPage /> sort, filters and the running balance', () => {
  beforeEach(() => {
    data.current = register;
    setSession({ mode: 'api', token: 't', organizationId: 'org', email: 'alex.morgan@example.com' });
    stubEngine(() => undefined);
  });

  it('shows the balance in date order, oldest or newest first', async () => {
    const user = userEvent.setup();
    await open();
    expect(balances()).toEqual(['1,000.00', '875.00', '835.00']);
    await user.click(screen.getByLabelText('Newest first'));
    expect(balances()).toEqual(['835.00', '875.00', '1,000.00']);
    expect(screen.queryByText(/running balance is hidden/i)).not.toBeInTheDocument();
  });

  it('blanks the balance while a column is sorted', async () => {
    const user = userEvent.setup();
    await open();
    const table = screen.getByRole('table', { name: 'Register' });
    await user.click(within(table).getByRole('button', { name: 'Payee' }));
    expect(balances()).toEqual(['', '']);
    expect(lines()[0]).toHaveTextContent('Harbor');
    expect(screen.getByText(/running balance is hidden/i)).toBeVisible();
    expect(screen.getByTestId('register-ending-balance')).toHaveTextContent('835.00');
  });

  it('blanks the balance under a column filter or the search, and brings it back', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(screen.getByLabelText('Filter Payee'), 'harb');
    expect(balances()).toEqual(['']);
    await user.clear(screen.getByLabelText('Filter Payee'));
    expect(balances()).toEqual(['1,000.00', '875.00', '835.00']);

    await user.type(screen.getByLabelText('Search register'), 'north');
    expect(balances()).toEqual(['']);
    expect(screen.getByText(/running balance is hidden/i)).toBeVisible();
  });

  it('does not offer the blank type of the beginning balance as a filter', async () => {
    await open();
    const filter = screen.getByLabelText('Filter Type');
    expect(within(filter).queryByRole('option', { name: '(Blank)' })).toBeNull();
    expect(within(filter).getAllByRole('option').length).toBeGreaterThan(1);
  });

  it('says that sorting covers only the lines shown when the engine cut the register', async () => {
    data.current = { ...register, notice: 'Only the first 2 lines are shown.' };
    await open();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Only the first 2 lines are shown. Sorting and filters cover only the lines shown here.',
    );
  });
});
