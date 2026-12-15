import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { resetClassicFeatures } from '@/data/engine/classic-features';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ClassicFeaturesNotice } from './ClassicFeaturesNotice';

const engine = (branches: boolean) =>
  stubEngine((req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/dashboard/boot')
      return { body: { features: [{ name: 'branches', is_accessible: branches }] } };
    if (p === '/api/branches') return { body: [{ id: 1, primary: true }] };
    return undefined;
  });

describe('Settings notice for classic branches and warehouses (P10a)', () => {
  beforeEach(() => {
    resetClassicFeatures();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('shows one line when branches are on', async () => {
    engine(true);
    renderRoute(() => <ClassicFeaturesNotice />);
    expect(await screen.findByRole('note')).toHaveTextContent(/classic branches feature on/);
  });

  it('shows nothing when they are off', async () => {
    const calls = engine(false);
    renderRoute(() => (
      <>
        <ClassicFeaturesNotice />
        <p>ready</p>
      </>
    ));
    await screen.findByText('ready');
    await vi.waitFor(() => expect(calls.some((c) => c.path === '/api/dashboard/boot')).toBe(true));
    expect(screen.queryByRole('note')).toBeNull();
  });
});
