import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { GearMenu } from './GearMenu';

const boot = (admin: boolean) =>
  stubEngine((req) =>
    new URL(req.url).pathname === '/api/dashboard/boot'
      ? {
          body: {
            abilities: admin
              ? [{ subject: 'all', action: 'manage' }]
              : [{ subject: 'SaleInvoice', action: 'View' }],
          },
        }
      : undefined,
  );

describe('Gear menu: API keys (P10a)', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('shows API keys to an administrator', async () => {
    boot(true);
    renderRoute(GearMenu);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('link', { name: 'API keys' })).toHaveAttribute(
      'href',
      '/settings/api-keys',
    );
  });

  it('hides API keys from everyone else', async () => {
    const calls = boot(false);
    renderRoute(GearMenu);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByRole('link', { name: 'Manage users' });
    await vi.waitFor(() => expect(calls.some((c) => c.path === '/api/dashboard/boot')).toBe(true));
    expect(screen.queryByRole('link', { name: 'API keys' })).toBeNull();
  });
});
