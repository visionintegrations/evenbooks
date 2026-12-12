import { afterEach, describe, expect, it, vi } from 'vitest';
import { loginSchema } from './LoginPage';
import { signin, SigninError } from '@/lib/auth/signin';
import { getSession, setSession } from '@/lib/auth/session';

describe('login', () => {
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
    const s = await signin('a@example.com', 'pw');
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
});
