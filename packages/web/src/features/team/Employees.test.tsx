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

  it('saves an employee without altering a three-decimal cost rate', async () => {
    const save = vi.spyOn(mockSource, 'saveCostRates');
    await mockSource.saveCostRates('employee', 'e1', [{ costRate: 27_385, effectiveFrom: '2026-01-01' }]);
    save.mockClear();
    renderRoute(EmployeesPage, { routePath: '/team' });
    await userEvent.click(await screen.findByText('Sam Ortiz'));
    await waitFor(() => expect(screen.getByLabelText('Cost rate, row 1')).toHaveValue('27.385'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('employee', 'e1', [
        { costRate: 27_385, effectiveFrom: '2026-01-01' },
      ]),
    );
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
