import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { getReturnTo, resetReturnTo, settingsSaveNote, trackReturnLocation } from './settings-exit';
import { SettingsChrome, UNSAVED_MESSAGE, useSettingsDirty } from './SettingsChrome';

function Editor() {
  const [text, setText] = useState('');
  useSettingsDirty(text !== '');
  return (
    <div>
      <label>
        Name
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Link to="/settings" search={{ tab: 'b' }}>
        Tab B
      </Link>
      <Link to="/settings" search={{ tab: 'a' }}>
        Tab A
      </Link>
    </div>
  );
}

function renderAt(initial: string[]) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const layout = createRoute({ getParentRoute: () => root, id: 'sl', component: SettingsChrome });
  const settings = createRoute({
    getParentRoute: () => layout,
    path: '/settings',
    validateSearch: (s: Record<string, unknown>): { tab?: string } =>
      typeof s.tab === 'string' ? { tab: s.tab } : {},
    component: Editor,
  });
  const invoices = createRoute({
    getParentRoute: () => root,
    path: '/invoices',
    component: () => (
      <div>
        <p>Invoices page</p>
        <Link to="/settings">Open settings</Link>
      </div>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: '/dashboard',
    component: () => <p>Home page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([layout.addChildren([settings]), invoices, home]),
    history: createMemoryHistory({ initialEntries: initial }),
  });
  trackReturnLocation(router);
  render(<RouterProvider router={router} />);
  return router;
}

describe('settings way out', () => {
  beforeEach(() => resetReturnTo());
  afterEach(() => vi.restoreAllMocks());

  it('Close and Done return to the page the user came from, not the previous tab', async () => {
    const user = userEvent.setup();
    renderAt(['/invoices']);
    await user.click(await screen.findByText('Open settings'));
    await user.click(await screen.findByText('Tab B'));
    await user.click(await screen.findByText('Tab A'));
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(await screen.findByText('Invoices page')).toBeInTheDocument();
    await user.click(screen.getByText('Open settings'));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Invoices page')).toBeInTheDocument();
  });

  it('goes Home when there is no page to return to (deep link or refresh)', async () => {
    const user = userEvent.setup();
    renderAt(['/settings']);
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Home page')).toBeInTheDocument();
    expect(getReturnTo()).toBe('/dashboard');
  });

  it('warns before Close with unsaved edits: Stay keeps them, Leave discards', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderAt(['/invoices', '/settings']);
    await user.type(await screen.findByLabelText('Name'), 'x');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(UNSAVED_MESSAGE));
    expect(screen.getByLabelText('Name')).toHaveValue('x');
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Home page')).toBeInTheDocument();
  });

  it('warns before a tab switch, and not when nothing changed', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const router = renderAt(['/settings']);
    await user.click(await screen.findByText('Tab B'));
    await waitFor(() => expect(router.state.location.search).toEqual({ tab: 'b' }));
    expect(confirm).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Name'), 'y');
    await user.click(screen.getByText('Tab A'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(router.state.location.search).toEqual({ tab: 'b' });
  });
});

describe('settingsSaveNote', () => {
  it('says plainly where a change saves', () => {
    expect(settingsSaveNote('/settings')).toMatch(/choose Save/);
    expect(settingsSaveNote('/settings/api-keys')).toMatch(/at once/);
  });
});
