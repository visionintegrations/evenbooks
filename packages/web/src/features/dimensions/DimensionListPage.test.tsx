import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { DimensionListPage } from './DimensionListPage';

const path = (req: Request) => new URL(req.url).pathname;

function engine(opts: { admin?: boolean; trackClasses?: boolean } = {}) {
  let rows = [
    { id: 1, name: 'North', active: true },
    { id: 2, name: 'South', active: true },
    { id: 3, name: 'Closed', active: false },
  ];
  return stubEngine((req, body) => {
    const p = path(req);
    const url = new URL(req.url);
    if (p === '/api/dashboard/boot')
      return {
        body: {
          abilities:
            opts.admin === false
              ? [{ subject: 'Customer', action: 'View' }]
              : [{ subject: 'all', action: 'manage' }],
        },
      };
    if (p === '/api/ob/dimensions/settings')
      return {
        body: {
          track_classes: opts.trackClasses ?? true,
          track_locations: false,
          class_assignment: 'per_line',
          location_label: 'Department',
        },
      };
    if (p === '/api/ob/classes' && req.method === 'GET')
      return {
        body: url.searchParams.get('include_inactive') ? rows : rows.filter((r) => r.active),
      };
    if (p === '/api/ob/classes' && req.method === 'POST') {
      const name = (body as { name: string }).name;
      if (rows.some((r) => r.name === name))
        return { status: 400, body: { errors: [{ type: 'DIMENSION_OPTION_NAME_EXISTS' }] } };
      const row = { id: 9, name, active: true };
      rows = [...rows, row];
      return { body: row };
    }
    const m = /^\/api\/ob\/classes\/(\d+)$/.exec(p);
    if (m && req.method === 'PUT') {
      rows = rows.map((r) => (r.id === Number(m[1]) ? { ...r, ...(body as object) } : r));
      return { body: rows.find((r) => r.id === Number(m[1])) };
    }
    return undefined;
  });
}

describe('Classes and locations', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('labels the location tab from settings and explains when tracking is off', async () => {
    engine();
    renderRoute(() => <DimensionListPage kind="location" />, { routePath: '/locations' });
    expect(await screen.findByTestId('tracking-off')).toHaveTextContent('Department tracking is off');
    expect(screen.getByRole('link', { name: 'Departments' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Turn it on in Settings/ })).toBeInTheDocument();
  });

  it('adds, renames, deactivates and shows inactive classes', async () => {
    const calls = engine();
    const user = userEvent.setup();
    renderRoute(() => <DimensionListPage kind="class" />, { routePath: '/classes' });
    const table = await screen.findByRole('table', { name: 'Classes' });
    expect(within(table).getByText('North')).toBeInTheDocument();
    expect(within(table).queryByText('Closed')).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'New class' }));
    await user.type(screen.getByLabelText('Name'), 'North');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/already used/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Coast');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Coast')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit South' }));
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Southwest');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Southwest')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Make inactive: North' }));
    await waitFor(() => expect(screen.queryByText('North')).not.toBeInTheDocument());

    await user.click(screen.getByRole('checkbox', { name: 'Show inactive' }));
    expect(await screen.findByText('Closed')).toBeInTheDocument();
    expect(screen.getByText('North')).toBeInTheDocument();
    expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/ob/classes', { name: 'North' }],
      ['POST', '/api/ob/classes', { name: 'Coast' }],
      ['PUT', '/api/ob/classes/2', { name: 'Southwest' }],
      ['PUT', '/api/ob/classes/1', { active: false }],
    ]);
  });

  it('is read-only for a role that can’t change settings', async () => {
    engine({ admin: false });
    renderRoute(() => <DimensionListPage kind="class" />, { routePath: '/classes' });
    await screen.findByRole('table', { name: 'Classes' });
    expect(await screen.findByText(/Only users who can change settings/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New class' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });
});
