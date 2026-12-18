import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { ToastProvider } from '@/components/ui/toast';
import { SettingsChrome, UNSAVED_MESSAGE } from '@/features/settings/SettingsChrome';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { parseRoleId, RoleEditorPage } from './RoleEditorPage';

const path = (req: Request) => new URL(req.url).pathname;

function engine() {
  return stubEngine((req) => {
    const p = path(req);
    if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
    if (p === '/api/auth/account')
      return { body: { id: 1, first_name: 'Pat', last_name: 'X', email: 'me@example.test' } };
    if (p === '/api/roles/permissions/schema') return { body: [] };
    if (p === '/api/users') return { body: [] };
    if (p === '/api/roles' && req.method === 'POST') return { status: 201, body: { id: 7 } };
    if (p === '/api/roles/999')
      return {
        status: 404,
        body: { statusCode: 404, errors: [{ type: 'ROLE_NOT_FOUND', message: 'Role not found' }] },
      };
    return undefined;
  });
}

describe('parseRoleId', () => {
  it('accepts positive whole numbers, treats no id as a new role, rejects anything else', () => {
    expect(parseRoleId(undefined)).toBeNull();
    expect(parseRoleId('12')).toBe(12);
    for (const bad of ['abc', '0', '-1', '1.5', '1e3', ' 7', '99999999999999999999']) {
      expect(parseRoleId(bad)).toBe('invalid');
    }
  });
});

describe('Role editor with a bad role id', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('shows "Role not found" for a non-numeric id instead of loading forever', async () => {
    const calls = engine();
    renderRoute(RoleEditorPage, {
      routePath: '/settings/users/roles/$roleId',
      url: '/settings/users/roles/abc',
    });
    expect(await screen.findByRole('heading', { name: 'Role not found' })).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByRole('link', { name: /Back to roles/ })).toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith('/api/roles/abc'))).toBe(false);
  });

  it('shows "Role not found" when the engine has no role with that id', async () => {
    engine();
    renderRoute(RoleEditorPage, {
      routePath: '/settings/users/roles/$roleId',
      url: '/settings/users/roles/999',
    });
    expect(await screen.findByRole('heading', { name: 'Role not found' })).toBeInTheDocument();
  });
});

describe('Role editor inside the settings frame', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderInChrome() {
    const root = createRootRoute({ component: () => <Outlet /> });
    const layout = createRoute({ getParentRoute: () => root, id: 'sl', component: SettingsChrome });
    const editor = createRoute({
      getParentRoute: () => layout,
      path: '/settings/users/roles/new',
      component: RoleEditorPage,
    });
    const list = createRoute({
      getParentRoute: () => layout,
      path: '/settings/users',
      validateSearch: (s: Record<string, unknown>): { tab?: string } =>
        typeof s.tab === 'string' ? { tab: s.tab } : {},
      component: () => <p>Roles list</p>,
    });
    const router = createRouter({
      routeTree: root.addChildren([layout.addChildren([editor, list])]),
      history: createMemoryHistory({ initialEntries: ['/settings/users/roles/new'] }),
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return router;
  }

  it('leaves for the roles list after a successful save without a false unsaved warning', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const calls = engine();
    renderInChrome();
    await user.type(await screen.findByLabelText('Role name'), 'Bookkeeper');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save role' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Save role' }));
    expect(await screen.findByText('Roles list')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/roles')).toBe(true);
    expect(confirm).not.toHaveBeenCalledWith(UNSAVED_MESSAGE);
  });

  it('still warns when leaving an unsaved role', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    engine();
    const router = renderInChrome();
    await user.type(await screen.findByLabelText('Role name'), 'Bookkeeper');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(UNSAVED_MESSAGE));
    expect(router.state.location.pathname).toBe('/settings/users/roles/new');
  });
});
