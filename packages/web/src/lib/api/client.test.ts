import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';
import { getSession, setSession } from '@/lib/auth/session';
import { NOTICES, takeSigninNotice } from '@/lib/auth/two-step';
import { request } from '@/data/engine/http';
import { resetMemberTwoStep } from '@/lib/auth/two-step-api';
import { errorMessage } from '@/lib/api/errors';
import { otherTabStores } from '@/test/other-tab';

// Paths whose generated types demand header params the middleware adds anyway.
const untypedGet = api.GET as unknown as (url: string) => Promise<unknown>;

const signedIn = () =>
  setSession({ mode: 'api', token: 'tok', organizationId: 'org', email: 'a@example.com' });

const answer401 = (body: unknown) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(body), { status: 401, headers: { 'content-type': 'application/json' } }),
  );

describe('api client sign-out rules (M8b)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    sessionStorage.clear();
  });

  it('signs out with a reason when the session was revoked', async () => {
    signedIn();
    vi.stubGlobal('fetch', answer401({ code: 'SESSION_REVOKED', errors: [{ type: 'SESSION_REVOKED' }] }));
    await api.GET('/api/auth/two-factor');
    expect(getSession()).toBeNull();
    expect(takeSigninNotice()).toBe(NOTICES.revoked);
  });

  it('signs out and points to setup when the company now requires two-step', async () => {
    signedIn();
    vi.stubGlobal('fetch', answer401({ errors: [{ type: 'TWO_FACTOR_SETUP_REQUIRED' }] }));
    await untypedGet('/api/ob/users/security');
    expect(getSession()).toBeNull();
    expect(takeSigninNotice()).toBe(NOTICES.setupRequired);
  });

  it('keeps the session when an auth route refuses a wrong code', async () => {
    signedIn();
    vi.stubGlobal('fetch', answer401({ errors: [{ type: 'TWO_FACTOR_CHALLENGE_INVALID' }] }));
    await api.POST('/api/auth/signin/2fa', { body: { challengeToken: 'x' } as never });
    expect(getSession()?.token).toBe('tok');
  });

  it('signs out as expired on a plain 401 outside the auth routes', async () => {
    signedIn();
    vi.stubGlobal('fetch', answer401({ message: 'Unauthorized' }));
    await untypedGet('/api/ob/users/security');
    expect(getSession()).toBeNull();
    expect(takeSigninNotice()).toBe(NOTICES.sessionExpired);
  });

  it('keeps the session and reports the error when a re-entered password or code is wrong', async () => {
    signedIn();
    vi.stubGlobal('fetch', answer401({ statusCode: 401, errors: [{ type: 'REAUTH_FAILED' }] }));
    const error = await resetMemberTwoStep(7, 'mistyped').catch((e: unknown) => e);
    expect(errorMessage(error)).toMatch(/password or code didn.t match/);
    expect(getSession()?.token).toBe('tok');
    expect(takeSigninNotice()).toBeNull();
  });

  it('leaves the sign-in another tab stored when this tab’s old token is refused', async () => {
    signedIn();
    const other = { mode: 'api', token: 'other', organizationId: 'o2', email: 'b@example.com' } as const;
    otherTabStores(other, { event: false });
    vi.stubGlobal('fetch', answer401({ message: 'Unauthorized' }));
    await untypedGet('/api/ob/users/security');
    expect(JSON.parse(localStorage.getItem('evenbooks.session')!)).toEqual(other);
    expect(getSession()).toEqual(other);
    expect(takeSigninNotice()).toBeNull();
  });

  it('keeps the session when a 401 answers a request sent with an older token', async () => {
    signedIn();
    // The request leaves with 'tok'; before it answers, a password change swaps in a new token.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        setSession({ mode: 'api', token: 'new-tok', organizationId: 'org', email: 'a@example.com' });
        return new Response(JSON.stringify({ code: 'SESSION_REVOKED' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    await untypedGet('/api/ob/users/security');
    expect(getSession()?.token).toBe('new-tok');
    expect(takeSigninNotice()).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        setSession({ mode: 'api', token: 'newer-tok', organizationId: 'org', email: 'a@example.com' });
        return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
      }),
    );
    await untypedGet('/api/ob/users/security');
    expect(getSession()?.token).toBe('newer-tok');
  });
});

describe('api client organization header (M8 add a company)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  const recordHeaders = () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        seen.push(req.headers.get('organization-id'));
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    return seen;
  };

  it('sends the open company by default', async () => {
    signedIn();
    const seen = recordHeaders();
    await untypedGet('/api/accounts');
    expect(seen).toEqual(['org']);
  });

  it('keeps an organization id the call names itself', async () => {
    signedIn();
    const seen = recordHeaders();
    await request('POST', '/api/organization/build', { body: {}, organizationId: 'org-new' });
    expect(seen).toEqual(['org-new']);
    expect(getSession()?.organizationId).toBe('org');
  });
});
