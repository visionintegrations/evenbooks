import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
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
