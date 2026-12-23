import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockOnboarding as M } from '@/mocks/api';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import {
  acceptInvite,
  authMeta,
  buildJobStatus,
  buildOrganization,
  checkInvite,
  confirmEmail,
  currentOrganization,
  getAccount,
  resendConfirmation,
  resetPassword,
  sendResetLink,
  signup,
} from './onboarding';

describe('engine onboarding calls (M8 P1)', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'robin.ash@example.test' }),
  );
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('reads auth meta without an auth header', async () => {
    let auth: string | null = 'unset';
    stubEngine((req) => {
      auth = req.headers.get('authorization');
      return { body: M.metaSignupDisabled };
    });
    expect(await authMeta()).toEqual({
      signupDisabled: true,
      signupHasExceptions: false,
      googleEnabled: false,
      appName: 'Evenbooks',
    });
    expect(auth).toBeNull();
  });

  it('reads that some emails can still sign up', async () => {
    stubEngine(() => ({ body: M.metaSignupExceptions }));
    expect(await authMeta()).toMatchObject({ signupDisabled: true, signupHasExceptions: true });
  });

  it('signs up with a trimmed camelCase body', async () => {
    const calls = stubEngine(() => ({ status: 201, body: M.signupCreated }));
    await signup({
      firstName: ' Robin ',
      lastName: 'Ash',
      email: ' robin.ash@example.test ',
      password: 'x'.repeat(10),
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/auth/signup',
      body: { firstName: 'Robin', lastName: 'Ash', email: 'robin.ash@example.test', password: 'xxxxxxxxxx' },
    });
  });

  it('maps EMAIL_EXISTS onto the email field', async () => {
    stubEngine(() => ({ status: 400, body: M.error('EMAIL_EXISTS') }));
    const err = await signup({
      firstName: 'a',
      lastName: 'b',
      email: 'a@example.test',
      password: 'p'.repeat(10),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).codes).toEqual(['EMAIL_EXISTS']);
    expect((err as ApiError).fieldErrors.email).toBe(
      'An account already uses this email. Sign in or reset your password.',
    );
  });

  it('shows our wording on 429', async () => {
    stubEngine(() => ({
      status: 429,
      body: { statusCode: 429, message: 'ThrottlerException: Too Many Requests' },
    }));
    await expect(sendResetLink('a@example.test')).rejects.toThrow(
      'Too many attempts. Wait a minute and try again.',
    );
  });

  it('confirms, resends, resets and reads the account', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/account') return { body: M.accountUnverified };
      return { body: {} };
    });
    await confirmEmail('a+b@example.test', 't1');
    await resendConfirmation();
    await sendResetLink(' a@example.test ');
    await resetPassword('tok/1', 'n'.repeat(10));
    expect(await getAccount()).toEqual({
      id: 11,
      firstName: 'Robin',
      lastName: 'Ash',
      email: 'robin.ash@example.test',
      verified: false,
    });
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/auth/signup/verify', { email: 'a+b@example.test', token: 't1' }],
      ['POST', '/api/auth/signup/verify/resend', undefined],
      ['POST', '/api/auth/send_reset_password', { email: 'a@example.test' }],
      ['POST', '/api/auth/reset_password/tok%2F1', { password: 'nnnnnnnnnn' }],
      ['GET', '/api/auth/account', undefined],
    ]);
  });

  it('checks and accepts an invitation', async () => {
    const calls = stubEngine((req) =>
      req.method === 'GET' ? { body: M.inviteCheck } : { body: { message: 'ok' } },
    );
    expect(await checkInvite('inv-1')).toEqual({
      email: 'sam.reed@example.test',
      organizationName: 'Willow Creek Pottery',
      acceptMode: 'new_account',
    });
    await acceptInvite('inv-1', { firstName: 'Sam', lastName: 'Reed', password: 'p'.repeat(10) });
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/invite/check/inv-1' });
    expect(calls[1]).toMatchObject({
      method: 'POST',
      path: '/api/invite/accept/inv-1',
      body: { firstName: 'Sam', lastName: 'Reed', password: 'pppppppppp' },
    });
  });

  it('reads the organization status', async () => {
    stubEngine(() => ({ body: M.organizationBuilding }));
    expect(await currentOrganization()).toEqual({
      organizationId: 'org-new',
      name: '',
      isReady: false,
      isBuildRunning: true,
      buildJobId: '41',
    });
  });

  it('builds the organization and reads the job', async () => {
    const calls = stubEngine((req) =>
      req.method === 'POST' ? { body: M.buildStarted } : { body: M.job('running', 40) },
    );
    const jobId = await buildOrganization({
      name: ' Willow Creek Pottery ',
      industry: '',
      country: 'US',
      baseCurrency: 'USD',
      timezone: 'America/Chicago',
      fiscalYearStart: 'april',
    });
    expect(jobId).toBe('41');
    expect(calls[0]!.body).toEqual({
      name: 'Willow Creek Pottery',
      location: 'US',
      baseCurrency: 'USD',
      timezone: 'America/Chicago',
      fiscalYear: 'april',
      language: 'en',
    });
    expect(await buildJobStatus('41')).toEqual({ id: '41', state: 'running', progress: 40 });
    expect(calls[1]).toMatchObject({ method: 'GET', path: '/api/organization/build/41' });
  });

  it('maps job flags to states', async () => {
    for (const state of ['waiting', 'running', 'completed', 'failed'] as const) {
      stubEngine(() => ({ body: M.job(state) }));
      expect((await buildJobStatus('41')).state).toBe(state);
    }
  });
});
