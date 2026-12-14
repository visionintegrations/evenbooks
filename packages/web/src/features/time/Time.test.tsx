import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { blankTimeValues, buildTimeInput, TimeActivityNewPage } from './TimeActivityPage';
import { TimesheetPage } from './TimesheetPage';
import { TimeEntriesPage } from './TimeEntriesPage';

const projects = [{ id: 'pr1', customerId: 'c02' }];

describe('buildTimeInput', () => {
  it('builds minutes from hh:mm and the project customer', () => {
    const r = buildTimeInput(
      blankTimeValues({
        worker: 'employee:e1',
        date: '2026-12-14',
        customerProject: 'p:pr1',
        itemId: 'i2',
        billable: true,
        rate: '65',
        time: '7:30',
        description: 'Setup',
      }),
      projects,
    );
    expect(r).toEqual({
      input: {
        workerType: 'employee',
        workerId: 'e1',
        date: '2026-12-14',
        customerId: 'c02',
        projectId: 'pr1',
        itemId: 'i2',
        billable: true,
        billRate: 6500,
        description: 'Setup',
        minutes: 450,
      },
    });
  });
  it('sends start, end and break instead of minutes', () => {
    const r = buildTimeInput(
      blankTimeValues({
        worker: 'vendor:v02',
        useClock: true,
        startTime: '8:00',
        endTime: '12:15',
        breakTime: '0:15',
      }),
      projects,
    );
    expect(r).toMatchObject({ input: { startTime: '08:00', endTime: '12:15', breakMinutes: 15 } });
    expect('minutes' in (r as { input: object }).input).toBe(false);
  });
  it.each([
    [{}, 'Choose a name (an employee or a vendor).'],
    [{ worker: 'employee:e1', time: 'x' }, 'Enter the time as 7:30 or 7.5 (up to 24 hours).'],
    [{ worker: 'employee:e1', time: '25' }, 'Enter the time as 7:30 or 7.5 (up to 24 hours).'],
    [
      { worker: 'employee:e1', time: '1', billable: true, customerProject: 'c:c01' },
      'Enter a rate per hour for billable time.',
    ],
    [
      { worker: 'employee:e1', time: '1', billable: true, rate: '10' },
      'Choose a customer or project for billable time.',
    ],
  ])('refuses %j', (patch, error) => {
    expect(buildTimeInput(blankTimeValues(patch), projects)).toEqual({ error });
  });
});

describe('single time activity form', () => {
  beforeEach(() => resetMockState());

  it('fills the rate from the employee, shows total time and amount, and saves', async () => {
    renderRoute(TimeActivityNewPage, { routePath: '/time/new', url: '/time/new?projectId=pr1' });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Name' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Sam Ortiz/ }));
    expect(screen.getByRole('combobox', { name: 'Customer/Project' })).toHaveValue(
      'Lakeside Community Center : Spring gala setup',
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Billable' }));
    expect(screen.getByLabelText('Rate per hour')).toHaveValue('65.00');
    await userEvent.type(screen.getByLabelText('Time *'), '0:20');
    expect(screen.getByTestId('time-total')).toHaveTextContent('0:20');
    // 0.33 h × 65.00 = 21.45
    expect(screen.getByTestId('time-amount')).toHaveTextContent('$21.45');
    await userEvent.click(screen.getByRole('button', { name: 'Save and new' }));
    await waitFor(async () =>
      expect((await mockSource.timeActivities({ projectId: 'pr1' })).some((t) => t.minutes === 20)).toBe(
        true,
      ),
    );
    const saved = (await mockSource.timeActivities({ projectId: 'pr1' })).find((t) => t.minutes === 20)!;
    expect(saved).toMatchObject({
      billRate: 6500,
      billableAmount: 2145,
      customerId: 'c02',
      status: 'unbilled',
    });
  });

  it('shows the start/end fields and the engine message on a bad range', async () => {
    renderRoute(TimeActivityNewPage, { routePath: '/time/new' });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Name' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Riley Brooks/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Enter start and end times' }));
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '17:00' } });
    await userEvent.type(screen.getByLabelText('Break'), '0:30');
    expect(screen.getByTestId('time-total')).toHaveTextContent('7:30');
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '08:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save and new' }));
    expect(await screen.findByText(/end after the start/)).toBeInTheDocument();
  });
});

describe('weekly timesheet', () => {
  beforeEach(() => resetMockState());

  it('loads the week, totals rows and days, and saves new cells', async () => {
    renderRoute(TimesheetPage, { routePath: '/time/timesheet' });
    expect(await screen.findByText('Choose a name to enter their week.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Name' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Sam Ortiz/ }));
    const grid = await screen.findByRole('table', { name: 'Timesheet' });
    // Sample: 7:30 Monday + 8:00 Tuesday on one row.
    await waitFor(() => expect(screen.getByTestId('ts-week-total')).toHaveTextContent('15:30'));
    expect(screen.getByTestId('ts-row-total-0')).toHaveTextContent('15:30');
    const rows = within(grid).getAllByRole('row');
    expect(rows.length).toBe(4); // header, saved row, blank row, footer
    await userEvent.click(within(grid).getByRole('combobox', { name: 'Customer/Project, row 2' }));
    await userEvent.click(
      await screen.findByRole('option', { name: /^Hillcrest School PTA : Graduation tent/ }),
    );
    const cells = within(grid)
      .getAllByLabelText(/, row 2$/)
      .filter((el) => el.tagName === 'INPUT' && /\d{4}-\d\d-\d\d/.test(el.getAttribute('aria-label') ?? ''));
    await userEvent.type(cells[3]!, '2.5');
    expect(screen.getByTestId('ts-row-total-1')).toHaveTextContent('2:30');
    expect(screen.getByTestId('ts-day-total-3')).toHaveTextContent('2:30');
    expect(screen.getByTestId('ts-week-total')).toHaveTextContent('18:00');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(
        (await mockSource.timeActivities({ projectId: 'pr2', workerId: 'e1' })).map((t) => t.minutes),
      ).toEqual([150]),
    );
  });

  it('blocks a save with an unreadable cell', async () => {
    renderRoute(TimesheetPage, { routePath: '/time/timesheet', url: '/time/timesheet?worker=employee:e2' });
    const grid = await screen.findByRole('table', { name: 'Timesheet' });
    const cell = within(grid)
      .getAllByRole('textbox')
      .find((el) => /Sun .*row 1$/.test(el.getAttribute('aria-label') ?? ''))!;
    await userEvent.type(cell, 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Row 1: enter time/)).toBeInTheDocument();
  });
});

describe('time entries list', () => {
  beforeEach(() => resetMockState());

  it('lists entries with status and totals, filtered by status', async () => {
    renderRoute(TimeEntriesPage, { routePath: '/time' });
    const table = await screen.findByRole('table', { name: 'Time entries' });
    await waitFor(() => expect(within(table).getAllByText('Unbilled').length).toBeGreaterThan(0));
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'billed');
    await waitFor(() => expect(within(table).queryAllByText('Unbilled')).toHaveLength(0));
    expect(within(table).getByText('Billed')).toBeInTheDocument();
  });
});
