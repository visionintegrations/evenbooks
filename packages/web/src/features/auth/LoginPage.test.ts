import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loginSchema } from './LoginPage';
import { signin, SigninError } from '@/lib/auth/signin';
import { getSession, setSession } from '@/lib/auth/session';

describe('login', () => {
  beforeEach(() => setSession(null)); // a signed-out page
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('validates email and password', () => {
    expect(loginSchema.safeParse({ email: '', password: '' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'not-an-email', password: 'x' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@example.com', password: 'x' }).success).toBe(true);
  });

  it('reads the snake_case sign-in response the engine actually sends', async () => {
    const fetchMock = vi.fn(async (req: Request) => {
      expect(new URL(req.url).pathname).toBe('/api/auth/signin');
      expect(await req.json()).toEqual({ email: 'a@example.com', password: 'pw' });
      return new Response(
        JSON.stringify({ access_token: 'tok', organization_id: 'org1', tenant_id: 7, user_id: 3 }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await signin('a@example.com', 'pw');
    if (outcome.kind !== 'session') throw new Error('expected a session');
    const s = outcome.session;
    expect(s).toMatchObject({ mode: 'api', token: 'tok', organizationId: 'org1', tenantId: 7, userId: 3 });
    setSession(s);
    expect(getSession()?.token).toBe('tok');
  });

  it('maps a 401 to a friendly error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{"errors":[]}', { status: 401, headers: { 'content-type': 'application/json' } }),
      ),
    );
    await expect(signin('a@example.com', 'bad')).rejects.toBeInstanceOf(SigninError);
  });

  it('returns the second step instead of a session for a two-step account (M8b)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              two_factor_required: true,
              challenge_token: 'ch1',
              challenge_expires_in: 300,
              purpose: 'verify',
              available_methods: [{ id: 'totp', kind: 'otp' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    const outcome = await signin('a@example.com', 'pw');
    expect(outcome.kind).toBe('challenge');
    if (outcome.kind === 'challenge') {
      expect(outcome.challenge).toMatchObject({ purpose: 'verify', token: 'ch1', methods: ['totp'] });
    }
    // No token is stored for a half-finished sign-in.
    expect(getSession()).toBeNull();
  });

  it('returns a setup step when the company requires two-step and the person has none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ two_factor_setup_required: true, challenge_token: 'ch2', purpose: 'setup' }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          ),
      ),
    );
    const outcome = await signin('a@example.com', 'pw');
    expect(outcome.kind === 'challenge' && outcome.challenge.purpose).toBe('setup');
  });
});
