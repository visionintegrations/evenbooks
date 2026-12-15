import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { budgetReport } from '@/mocks/budgets';
import { renderRoute } from '@/test/render-route';
import { BudgetGridView } from './BudgetGridPage';
import { BudgetsListPage } from './BudgetsListPage';
import { ReportViewerPage } from '@/features/reports/ReportViewerPage';

// The sample budget, the Add budget defaults and the actuals all follow "today": pin it (local noon, mid-year) so
// the tests do not depend on the real clock. Only Date is faked; timers stay real for user-event and waitFor.
const NOW = new Date(2026, 5, 15, 12);
const fy = NOW.getFullYear();

// A focused cell selects its text on the next animation frame. Typing before that frame lets the late select()
// swallow the first keystrokes ("100" becomes "00"), so wait one frame after focusing a cell. rAF callbacks run in
// order, so this one runs after the cell's.
const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

describe('Budgets (sample data)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    resetMockState();
  });
  afterEach(() => {
    resetMockState();
    vi.useRealTimers();
  });

  it('lists budgets and adds one, then opens its grid', async () => {
    const user = userEvent.setup();
    const { router } = renderRoute(() => <BudgetsListPage />, { routePath: '/budgets' });
    const row = await screen.findByRole('row', { name: new RegExp(`FY${fy} operating budget`) });
    expect(row).toHaveTextContent('Monthly');
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Give the budget a name.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Quarterly plan');
    await user.selectOptions(screen.getByLabelText('Interval'), 'quarter');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/budgets\/bud\d+$/));
    const created = (await mockSource.budgets()).find((b) => b.name === 'Quarterly plan');
    expect(created).toMatchObject({ interval: 'quarter', subdivideBy: 'none', fiscalYear: fy });
  });

  it('notes pre-filled actuals that had no class after Add budget', async () => {
    const real = mockSource.createBudget;
    const spy = vi.spyOn(mockSource, 'createBudget').mockImplementation(async (input) => ({
      ...(await real(input)),
      subdivideBy: 'class',
      prefillUnassigned: 7250,
    }));
    const user = userEvent.setup();
    renderRoute(() => <BudgetsListPage />, { routePath: '/budgets' });
    await user.click(await screen.findByRole('button', { name: 'Add budget' }));
    await user.type(await screen.findByLabelText('Name'), 'Class plan');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByText(/had no class, so they were not added to this budget/),
    ).toBeInTheDocument();
    spy.mockRestore();
  });

  it('enters, pastes and saves amounts; a quarter is split to months with the remainder last', async () => {
    const b = await mockSource.createBudget({
      name: 'Q plan',
      fiscalYear: fy,
      interval: 'quarter',
      subdivideBy: 'none',
      prefillYear: null,
    });
    const user = userEvent.setup();
    renderRoute(() => <BudgetGridView id={b.id} subdivision={null} />, { routePath: '/budgets/x' });
    const q1 = await screen.findByLabelText(`Design fees, Q1 ${fy}`);
    // Cells stay read-only until the role's abilities load (a separate query); typing before then is ignored.
    await waitFor(() => expect(q1).not.toHaveAttribute('readonly'));
    await user.click(q1);
    await nextFrame();
    await user.keyboard('100');
    expect(screen.getByText(/is saved month by month: .*33\.33.*33\.33.*33\.34/)).toBeInTheDocument();
    await user.keyboard('{Tab}');
    const q2 = screen.getByLabelText(`Design fees, Q2 ${fy}`);
    expect(q2).toHaveFocus();
    expect(q1).toHaveValue('100.00');
    await nextFrame();

    // A block from a spreadsheet, starting at Q2: two rows, with a negative in parentheses and a blank.
    await user.paste('$1,000.00\t(5.00)\n2\t\n');
    expect(screen.getByText('Pasted 4 amounts.')).toBeInTheDocument();
    const workshops = screen.getByRole('row', { name: /Workshop sales/ });
    expect(within(workshops).getByLabelText(`Workshop sales, Q2 ${fy}`)).toHaveValue('2.00');

    const design = screen.getByRole('row', { name: /^Design fees/ });
    expect(design).toHaveTextContent('1,095.00'); // 100 + 1,000 - 5
    expect(screen.getByRole('row', { name: /Total income/ })).toHaveTextContent('1,097.00');

    // Clear a row, then save only the changed cells.
    await user.click(screen.getByRole('button', { name: 'Row actions for Workshop sales' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Clear row' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Budget “Q plan” saved\./)).toBeInTheDocument();

    const report = budgetReport('budget-overview', 'Budget Overview', { budgetId: b.id, columns: 'months' });
    const income = report.rows.find((r) => r.id === 'income');
    const fees = income?.children?.find((r) => r.id === 'b-inc-1');
    expect(fees?.cells[`${fy}-01-01`]).toBe(33.33);
    expect(fees?.cells[`${fy}-03-01`]).toBe(33.34);
    expect(fees?.cells.total).toBe(1095);
  });

  it('runs Budget vs. Actuals for the first budget with a two-level header', async () => {
    renderRoute(() => <ReportViewerPage reportKey="budget-vs-actuals" search={{ columns: 'quarters' }} />, {
      routePath: '/reports/budget-vs-actuals',
    });
    expect(await screen.findByRole('columnheader', { name: `Q1 ${fy} Budget` })).toBeInTheDocument();
    expect(screen.getByLabelText('Budget')).toHaveDisplayValue(`FY${fy} operating budget (sample) (FY${fy})`);
    expect(screen.getByRole('columnheader', { name: 'Total % of budget' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Total' })).toHaveAttribute('colspan', '4');
    expect(screen.getByRole('row', { name: /^Net Income/ })).toBeInTheDocument();
  });
});
