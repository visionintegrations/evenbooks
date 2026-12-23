import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isRedirect } from '@tanstack/react-router';
import { mockOnboarding as M } from '@/mocks/api';
import { stubEngine } from '@/test/stub-engine';
import { accountStatus, requireReadyAccount, resetAccountGate } from './account-gate';
import { DEMO_SESSION, getSession, setSession, signOut } from './session';
import { NOTICES, takeSigninNotice } from './two-step';

const API = {
  mode: 'api' as const,
  token: 'tok',
  organizationId: 'org-new',
  email: 'robin.ash@example.test',
};

/** Runs the guard; returns the redirect target, or null when it lets the route load. */
async function guard(): Promise<string | null> {
  try {
    await requireReadyAccount();
    return null;
  } catch (e) {
    if (isRedirect(e)) return (e.options as { to?: string }).to ?? '?';
    throw e;
  }
}

function engine(account: unknown, org: unknown) {
  return stubEngine((req) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/auth/account') return { body: account };
    if (path === '/api/organization/current') return { body: org };
    return undefined;
  });
}

describe('account gate', () => {
  beforeEach(() => {
    resetAccountGate();
    setSession(API);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('sends an unverified user to /verify-email without reading the organization', async () => {
    const calls = engine(M.accountUnverified, M.organizationReady);
    expect(await guard()).toBe('/verify-email');
    expect(calls.map((c) => c.path)).toEqual(['/api/auth/account']);
  });

  it('sends a user whose company is not built to /setup', async () => {
    engine(M.accountVerified, M.organizationNotReady);
    expect(await guard()).toBe('/setup');
  });

  it('lets a ready account through and caches the pass for the session', async () => {
    const calls = engine(M.accountVerified, M.organizationReady);
    expect(await guard()).toBeNull();
    expect(await guard()).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('checks again after sign-out and with a new session', async () => {
    const calls = engine(M.accountVerified, M.organizationReady);
    await guard();
    signOut();
    setSession({ ...API, token: 'tok-2' });
    await guard();
    expect(calls).toHaveLength(4);
  });

  it('does not cache a not-ready result', async () => {
    const calls = engine(M.accountVerified, M.organizationNotReady);
    await guard();
    await guard();
    expect(calls).toHaveLength(4);
  });

  it('skips sample-data sessions', async () => {
    setSession(DEMO_SESSION);
    const calls = engine(M.accountUnverified, M.organizationNotReady);
    expect(await guard()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('signs out and goes to /login when the account call answers 401', async () => {
    stubEngine(() => ({ status: 401, body: { message: 'Unauthorized' } }));
    expect(await guard()).toBe('/login');
    expect(getSession()).toBeNull();
  });

  it('keeps the way back and says the sign-in expired', async () => {
    stubEngine(() => ({ status: 401, body: { message: 'Unauthorized' } }));
    const thrown = await requireReadyAccount('/invoices?status=open').catch((e: unknown) => e);
    expect(isRedirect(thrown) && thrown.options).toMatchObject({
      to: '/login',
      search: { redirect: '/invoices?status=open' },
    });
    expect(takeSigninNotice()).toBe(NOTICES.sessionExpired);
  });

  it('lets the route load when the engine is down, and checks again next time', async () => {
    stubEngine(() => ({ status: 503, body: {} }));
    expect(await guard()).toBeNull();
    const calls = engine(M.accountVerified, M.organizationNotReady);
    expect(await guard()).toBe('/setup');
    expect(calls).toHaveLength(2);
  });

  it('shares one check between concurrent callers', async () => {
    const calls = engine(M.accountVerified, M.organizationReady);
    expect(await Promise.all([accountStatus(), accountStatus()])).toEqual(['ready', 'ready']);
    expect(calls).toHaveLength(2);
  });
});
