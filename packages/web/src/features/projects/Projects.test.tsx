import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ProjectsPage, filterProjects } from './ProjectsPage';
import { ProjectDetailPage } from './ProjectDetailPage';
import { projectFormErrors } from './ProjectFormSheet';

const role = (...pairs: [string, string][]) => pairs.map(([subject, action]) => ({ subject, action }));

describe('projects screens (sample data)', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('lists in-progress projects with income, costs and profit', async () => {
    renderRoute(ProjectsPage, { routePath: '/projects' });
    const table = await screen.findByRole('table', { name: 'Projects' });
    const row = await within(table).findByRole('row', { name: /Spring gala setup/ });
    // 6,120.00 income; 1,850.00 in the books + labor 210.00 + 224.00 + 96.00 = 2,380.00; profit 3,740.00
    await waitFor(() => expect(row).toHaveTextContent('6,120.00'));
    expect(row).toHaveTextContent('2,380.00');
    expect(row).toHaveTextContent('3,740.00');
    expect(within(table).queryByText('Reunion weekend')).toBeNull();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'all');
    expect(await within(table).findByText('Reunion weekend')).toBeInTheDocument();
  });

  it('hides money columns and New project without the abilities', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['Project', 'View']));
    const profit = vi.spyOn(mockSource, 'projectProfitability');
    renderRoute(ProjectsPage, { routePath: '/projects' });
    await screen.findByText('Spring gala setup');
    expect(screen.queryByRole('columnheader', { name: /Income/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    expect(profit).not.toHaveBeenCalled();
  });

  it('creates a project from the drawer and checks fields first', async () => {
    const { router } = renderRoute(ProjectsPage, { routePath: '/projects' });
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a project name.')).toBeInTheDocument();
    expect(screen.getByText('Choose a customer.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Project name *'), 'Winter fair');
    await userEvent.click(screen.getByRole('combobox', { name: 'Customer' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Avery Chen/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/projects\/pr\d+$/));
    expect((await mockSource.projects()).map((p) => p.name)).toContain('Winter fair');
  });

  it('shows the overview with the labor note, and status actions', async () => {
    renderRoute(ProjectDetailPage, { routePath: '/projects/$id', url: '/projects/pr1' });
    expect(await screen.findByRole('heading', { name: /Spring gala setup/ })).toBeInTheDocument();
    expect(await screen.findByText('$3,740.00')).toBeInTheDocument();
    expect(screen.getByText(/not posted to the books/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More project actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark as completed' }));
    await waitFor(async () => expect((await mockSource.project('pr1')).status).toBe('completed'));
  });

  it('shows income only when the role cannot view costs', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['Project', 'View'], ['TimeActivity', 'View']));
    vi.spyOn(mockSource, 'projectSummary').mockResolvedValue({
      income: 60000,
      unbilledTimeAmount: 3300,
      hours: 1,
    });
    renderRoute(ProjectDetailPage, { routePath: '/projects/$id', url: '/projects/pr1' });
    expect(await screen.findByText('$600.00')).toBeInTheDocument();
    expect(screen.queryByText('Profit')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Transactions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('hides the time and report tabs without the time view ability', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['Project', 'View']));
    renderRoute(ProjectDetailPage, { routePath: '/projects/$id', url: '/projects/pr1' });
    expect(await screen.findByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Time activity' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Project reports' })).toBeNull();
  });

  it('lists the project time and transactions in their tabs', async () => {
    renderRoute(ProjectDetailPage, { routePath: '/projects/$id', url: '/projects/pr1' });
    await userEvent.click(await screen.findByRole('tab', { name: 'Time activity' }));
    const time = await screen.findByRole('table', { name: 'Time entries' });
    await waitFor(() => expect(within(time).getAllByRole('row').length).toBeGreaterThan(2));
    await userEvent.click(screen.getByRole('tab', { name: 'Transactions' }));
    expect(await screen.findByRole('table', { name: 'Transaction List' })).toHaveTextContent('6,120.00');
  });
});

describe('project rules', () => {
  it('filters by status and by name or customer', () => {
    const p = (name: string, customerName: string, status: 'in_progress' | 'completed') =>
      ({ id: name, name, customerName, status }) as never;
    const list = [p('Patio', 'Harbor Dental', 'in_progress'), p('Deck', 'Maple Bakery', 'completed')];
    expect(filterProjects(list, 'in_progress', '').map((x: { name: string }) => x.name)).toEqual(['Patio']);
    expect(filterProjects(list, 'all', 'maple').map((x: { name: string }) => x.name)).toEqual(['Deck']);
  });
  it('checks the project form', () => {
    expect(
      projectFormErrors({
        name: ' ',
        customerId: '',
        startDate: '2026-05-01',
        endDate: '2026-04-01',
        description: '',
        costEstimate: 'abc',
      }),
    ).toEqual({
      name: 'Enter a project name.',
      customerId: 'Choose a customer.',
      endDate: 'The end date is before the start date.',
      costEstimate: 'Enter an amount, e.g. 1,500.00.',
    });
  });
});
