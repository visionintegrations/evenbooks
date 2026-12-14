import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { buildCostRates, EmployeesPage } from './EmployeesPage';

describe('buildCostRates', () => {
  const r = (rate: string, from: string) => ({ key: 0, rate, from });
  it('sorts rows by start date and skips blank rows', () => {
    expect(buildCostRates([r('32.50', '2026-07-01'), r('', ''), r('30', '2026-01-01')])).toEqual({
      rates: [
        { costRate: 30_000, effectiveFrom: '2026-01-01' },
        { costRate: 32_500, effectiveFrom: '2026-07-01' },
      ],
    });
  });
  it('ignores rows with a blank rate, even when they carry a date', () => {
    expect(buildCostRates([r('', '2026-12-14')])).toEqual({ rates: [] });
    expect(buildCostRates([r('  ', '2026-12-14'), r('30', '2026-01-01')])).toEqual({
      rates: [{ costRate: 30_000, effectiveFrom: '2026-01-01' }],
    });
  });
  it('keeps three-decimal rates exact', () => {
    expect(buildCostRates([r('27.385', '2026-01-01')])).toEqual({
      rates: [{ costRate: 27_385, effectiveFrom: '2026-01-01' }],
    });
  });
  it('refuses bad amounts, missing dates and duplicate dates', () => {
    expect(buildCostRates([r('x', '2026-01-01')])).toEqual({
      error: 'Enter each cost rate as an amount per hour (up to 3 decimals).',
    });
    expect(buildCostRates([r('30', '')])).toEqual({ error: 'Enter the date each cost rate starts.' });
    expect(buildCostRates([r('30', '  ')])).toEqual({ error: 'Enter the date each cost rate starts.' });
    expect(buildCostRates([r('30', '2026-01-01'), r('31', '2026-01-01')])).toEqual({
      error: 'Two cost rates start on the same date.',
    });
  });
});

describe('employees screen (sample data)', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('adds an employee with a bill rate and a labor cost rate', async () => {
    renderRoute(EmployeesPage, { routePath: '/team' });
    expect(await screen.findByText('Sam Ortiz')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add employee' }));
    await userEvent.type(screen.getByLabelText('First name'), 'Dana');
    await userEvent.type(screen.getByLabelText('Last name'), 'Wells');
    expect(screen.getByLabelText('Display name *')).toHaveValue('Dana Wells');
    await userEvent.type(screen.getByLabelText('Bill rate (/hr)'), '70');
    await userEvent.type(screen.getByLabelText('Cost rate, row 1'), '31.25');
    fireEvent.change(screen.getByLabelText('Effective from, row 1'), { target: { value: '2026-02-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await mockSource.employees()).find((e) => e.displayName === 'Dana Wells')).toMatchObject({
        defaultBillRate: 70_000,
      }),
    );
    const dana = (await mockSource.employees()).find((e) => e.displayName === 'Dana Wells')!;
    expect(await mockSource.costRates('employee', dana.id)).toEqual([
      { costRate: 31_250, effectiveFrom: '2026-02-01' },
    ]);
  });

  it('adds an employee with only a name: no cost-rate PUT', async () => {
    const save = vi.spyOn(mockSource, 'saveCostRates');
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    expect(await screen.findByText('Sam Ortiz')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add employee' }));
    await userEvent.type(screen.getByLabelText('Display name *'), 'Jo Park');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saveEmp).toHaveBeenCalledWith(null, expect.objectContaining({ displayName: 'Jo Park' })),
    );
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText(/Enter each cost rate/)).toBeNull();
  });

  it('a name-only edit of an employee with no cost rates saves without a cost-rate PUT', async () => {
    vi.spyOn(mockSource, 'costRates').mockResolvedValue([]);
    const save = vi.spyOn(mockSource, 'saveCostRates');
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    await waitFor(() => expect(screen.getByLabelText('Cost rate, row 1')).toHaveValue(''));
    const name = screen.getByLabelText('Display name *');
    await userEvent.clear(name);
    await userEvent.type(name, 'Sam O.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saveEmp).toHaveBeenCalledWith('e1', expect.objectContaining({ displayName: 'Sam O.' })),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses a filled cost rate with a blank start date', async () => {
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    expect(await screen.findByText('Sam Ortiz')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add employee' }));
    await userEvent.type(screen.getByLabelText('Display name *'), 'Jo Park');
    await userEvent.type(screen.getByLabelText('Cost rate, row 1'), '30');
    fireEvent.change(screen.getByLabelText('Effective from, row 1'), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter the date each cost rate starts.')).toBeInTheDocument();
    expect(saveEmp).not.toHaveBeenCalled();
  });

  it('hides cost rates without the view-costs ability', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue([
      { subject: 'TimeActivity', action: 'View' },
      { subject: 'Employee', action: 'manage-employees' },
    ]);
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    expect(await screen.findByLabelText('Display name *')).toHaveValue('Sam Ortiz');
    expect(screen.queryByText('Labor cost rates')).toBeNull();
  });

  it('sends no cost-rate PUT when the rows are unchanged, and sends edited rates exactly', async () => {
    const save = vi.spyOn(mockSource, 'saveCostRates');
    await mockSource.saveCostRates('employee', 'e1', [{ costRate: 27_385, effectiveFrom: '2026-01-01' }]);
    save.mockClear();
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    await waitFor(() => expect(screen.getByLabelText('Cost rate, row 1')).toHaveValue('27.385'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveEmp).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();

    await userEvent.click(await screen.findByText('Sam Ortiz'));
    await waitFor(() => expect(screen.getByLabelText('Cost rate, row 1')).toHaveValue('27.385'));
    await userEvent.click(screen.getByRole('button', { name: 'Add a rate' }));
    await userEvent.type(screen.getByLabelText('Cost rate, row 2'), '29.125');
    fireEvent.change(screen.getByLabelText('Effective from, row 2'), { target: { value: '2026-07-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('employee', 'e1', [
        { costRate: 27_385, effectiveFrom: '2026-01-01' },
        { costRate: 29_125, effectiveFrom: '2026-07-01' },
      ]),
    );
  });

  it.each([
    ['failed to load', () => Promise.reject(new Error('boom'))],
    ['has not loaded', () => new Promise<never>(() => {})],
  ])('a name-only edit sends no cost-rate PUT when the cost rates %s', async (_label, impl) => {
    vi.spyOn(mockSource, 'costRates').mockImplementation(impl);
    const save = vi.spyOn(mockSource, 'saveCostRates');
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    const name = await screen.findByLabelText('Display name *');
    await userEvent.clear(name);
    await userEvent.type(name, 'Sam Ortiz-Lee');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saveEmp).toHaveBeenCalledWith('e1', expect.objectContaining({ displayName: 'Sam Ortiz-Lee' })),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("does not carry one employee's cost rate rows into another's", async () => {
    const real = mockSource.costRates.bind(mockSource);
    vi.spyOn(mockSource, 'costRates').mockImplementation((type, id) =>
      id === 'e1' ? real(type, id) : new Promise<never>(() => {}),
    );
    const save = vi.spyOn(mockSource, 'saveCostRates');
    const saveEmp = vi.spyOn(mockSource, 'saveEmployee');
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    await waitFor(() => expect(screen.getByLabelText('Cost rate, row 1')).toHaveValue('28.00'));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByText('Riley Brooks'));
    expect(await screen.findByLabelText('Display name *')).toHaveValue('Riley Brooks');
    expect(screen.queryByDisplayValue('28.00')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveEmp).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
  });

  it('drops email, phone and bill rate when the engine leaves them out', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue([{ subject: 'TimeActivity', action: 'View' }]);
    vi.spyOn(mockSource, 'employees').mockResolvedValue([
      {
        id: 'e1',
        displayName: 'Sam Ortiz',
        firstName: '',
        lastName: '',
        email: '',
        phone: '',
        active: true,
        notes: '',
      },
    ]);
    renderRoute(EmployeesPage, { routePath: '/team' });
    expect(await screen.findByText('Sam Ortiz')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Email/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Phone/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Bill rate/ })).toBeNull();
  });
});
