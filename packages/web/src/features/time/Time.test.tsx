import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { blankTimeValues, buildTimeInput, TimeActivityNewPage } from './TimeActivityPage';
import { TimesheetPage } from './TimesheetPage';
import { TimeEntriesPage } from './TimeEntriesPage';

const projects = [{ id: 'pr1', customerId: 'c02' }];

/** Sunday of the sample's billed entry (t3: Riley Brooks, 6 days before this week's Sunday). */
const billedWeek = () => {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay() - 6);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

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
        billRate: 65_000,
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
      { worker: 'employee:e1', time: '1', billable: true, customerProject: 'c:c01', rate: 'abc' },
      'Enter the rate per hour as a number with up to 3 decimals.',
    ],
    [
      { worker: 'employee:e1', time: '1', billable: true, customerProject: 'c:c01', rate: '1.2345' },
      'Enter the rate per hour as a number with up to 3 decimals.',
    ],
    [
      { worker: 'employee:e1', time: '1', billable: true, rate: '10' },
      'Choose a customer or project for billable time.',
    ],
  ])('refuses %j', (patch, error) => {
    expect(buildTimeInput(blankTimeValues(patch), projects)).toEqual({ error });
  });
  it('keeps a three-decimal rate exact and sends a blank billable rate as null', () => {
    const base = { worker: 'employee:e1', time: '1', billable: true, customerProject: 'c:c01' };
    expect(buildTimeInput(blankTimeValues({ ...base, rate: '12.345' }), projects)).toMatchObject({
      input: { billRate: 12_345 },
    });
    expect(buildTimeInput(blankTimeValues(base), projects)).toMatchObject({ input: { billRate: null } });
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
      expect((await mockSource.timeActivities({ projectId: 'pr1' })).rows.some((t) => t.minutes === 20)).toBe(
        true,
      ),
    );
    const saved = (await mockSource.timeActivities({ projectId: 'pr1' })).rows.find((t) => t.minutes === 20)!;
    expect(saved).toMatchObject({
      billRate: 65_000,
      billableAmount: 2145,
      customerId: 'c02',
      status: 'unbilled',
    });
  });

  it('leaves the rate blank when the employee rate is hidden, and the engine default applies', async () => {
    const original = mockSource.employees;
    mockSource.employees = async () =>
      (await original()).map(
        ({ defaultBillRate: _hidden, ...e }) => e as typeof e & { defaultBillRate?: never },
      );
    try {
      renderRoute(TimeActivityNewPage, { routePath: '/time/new', url: '/time/new?projectId=pr1' });
      await userEvent.click(await screen.findByRole('combobox', { name: 'Name' }));
      await userEvent.click(await screen.findByRole('option', { name: /^Sam Ortiz/ }));
      await userEvent.click(screen.getByRole('combobox', { name: 'Service' }));
      await userEvent.click((await screen.findAllByRole('option'))[0]!);
      await userEvent.click(screen.getByRole('checkbox', { name: 'Billable' }));
      expect(screen.getByLabelText('Rate per hour')).toHaveValue('');
      await userEvent.type(screen.getByLabelText('Time *'), '1:00');
      expect(screen.getByTestId('time-amount')).toHaveTextContent('–');
      await userEvent.click(screen.getByRole('button', { name: 'Save and new' }));
      // The sample source applies the engine precedence: the employee's default bill rate (65.00).
      await waitFor(async () =>
        expect(
          (await mockSource.timeActivities({ projectId: 'pr1' })).rows.find((t) => t.minutes === 60),
        ).toMatchObject({ billRate: 65_000, billableAmount: 6500 }),
      );
    } finally {
      mockSource.employees = original;
    }
  });

  describe('service price prefill (employee without a default bill rate)', () => {
    afterEach(() => vi.restoreAllMocks());
    const setup = async (salesPriceMills: number | undefined) => {
      const employees = mockSource.employees.bind(mockSource);
      const items = mockSource.items.bind(mockSource);
      vi.spyOn(mockSource, 'employees').mockImplementation(async () =>
        (await employees()).map((e) => ({ ...e, defaultBillRate: null })),
      );
      // The cents price is what a 12.345 engine price rounds to; only salesPriceMills is full precision.
      vi.spyOn(mockSource, 'items').mockImplementation(async (...a: Parameters<typeof items>) =>
        (await items(...a)).map((i) => ({ ...i, salesPrice: 1_235, salesPriceMills })),
      );
      const save = vi.spyOn(mockSource, 'saveTimeActivity');
      renderRoute(TimeActivityNewPage, { routePath: '/time/new', url: '/time/new?projectId=pr1' });
      await userEvent.click(await screen.findByRole('combobox', { name: 'Name' }));
      await userEvent.click(await screen.findByRole('option', { name: /^Sam Ortiz/ }));
      await userEvent.click(screen.getByRole('combobox', { name: 'Service' }));
      await userEvent.click((await screen.findAllByRole('option'))[0]!);
      await userEvent.click(screen.getByRole('checkbox', { name: 'Billable' }));
      await userEvent.type(screen.getByLabelText('Time *'), '1:00');
      return save;
    };

    it('prefills a 3-decimal service price exactly', async () => {
      const save = await setup(12_345);
      expect(screen.getByLabelText('Rate per hour')).toHaveValue('12.345');
      expect(screen.getByTestId('time-amount')).toHaveTextContent('$12.35');
      await userEvent.click(screen.getByRole('button', { name: 'Save and new' }));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith(null, expect.objectContaining({ billRate: 12_345 })),
      );
    });

    it('leaves the rate blank (sent as null) and shows – without a full-precision price', async () => {
      const save = await setup(undefined);
      expect(screen.getByLabelText('Rate per hour')).toHaveValue('');
      expect(screen.getByTestId('time-amount')).toHaveTextContent('–');
      await userEvent.click(screen.getByRole('button', { name: 'Save and new' }));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith(null, expect.objectContaining({ billRate: null })),
      );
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
        (await mockSource.timeActivities({ projectId: 'pr2', workerId: 'e1' })).rows.map((t) => t.minutes),
      ).toEqual([150]),
    );
  });

  it('locks customer, service, billable and rate on a row with billed time', async () => {
    renderRoute(TimesheetPage, {
      routePath: '/time/timesheet',
      url: `/time/timesheet?worker=employee:e2&week=${billedWeek()}`,
    });
    const grid = await screen.findByRole('table', { name: 'Timesheet' });
    await waitFor(() =>
      expect(within(grid).getByRole('checkbox', { name: 'Billable, row 1' })).toBeDisabled(),
    );
    expect(within(grid).getByRole('combobox', { name: 'Customer/Project, row 1' })).toBeDisabled();
    expect(within(grid).getByRole('combobox', { name: 'Service, row 1' })).toBeDisabled();
    expect(within(grid).getByLabelText('Rate, row 1')).toBeDisabled();
    expect(within(grid).getByRole('checkbox', { name: 'Billable, row 2' })).not.toBeDisabled();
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

  it('says the list is partial and drops the totals when the engine has more entries', async () => {
    const original = mockSource.timeActivities;
    mockSource.timeActivities = async (query) => {
      const r = await original(query);
      return { rows: r.rows, total: r.rows.length + 4_000 };
    };
    try {
      renderRoute(TimeEntriesPage, { routePath: '/time' });
      expect(await screen.findByRole('status', { name: 'Partial list' })).toHaveTextContent(
        /^Showing \d+ of [\d,]+ entries/,
      );
      expect(screen.queryByText(/unbilled$/)).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Filter Status')).not.toBeInTheDocument();
    } finally {
      mockSource.timeActivities = original;
    }
  });

  it('lists entries with status and totals, filtered by status', async () => {
    renderRoute(TimeEntriesPage, { routePath: '/time' });
    const table = await screen.findByRole('table', { name: 'Time entries' });
    await waitFor(() =>
      expect(within(table).getAllByText('Unbilled', { ignore: 'option' }).length).toBeGreaterThan(0),
    );
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'billed');
    await waitFor(() =>
      expect(within(table).queryAllByText('Unbilled', { ignore: 'option' })).toHaveLength(0),
    );
    expect(within(table).getByText('Billed', { ignore: 'option' })).toBeInTheDocument();
  });

  it('totals only the entries the column filters match', async () => {
    renderRoute(TimeEntriesPage, { routePath: '/time' });
    await screen.findByRole('table', { name: 'Time entries' });
    const totals = () => screen.getByText(/unbilled$/).textContent;
    await waitFor(() => expect(totals()).not.toMatch(/^0:00/));
    const all = totals();
    fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Billed' } });
    await waitFor(() => expect(totals()).toContain('$0.00 unbilled'));
    expect(totals()).not.toBe(all);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(totals()).toBe(all));
  });
});
