import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLASSIC_COOKIE_NAMES, writeClassicCookies } from './classic-cookies';
import { DEMO_SESSION, setSession, signOut, type Session } from './session';

const api: Session = {
  mode: 'api',
  token: 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6OX0.sig',
  organizationId: 'org-a',
  tenantId: 4,
  userId: 9,
  email: 'a@example.test',
};

function cookies(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of document.cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name) out[name] = decodeURIComponent(rest.join('='));
  }
  return out;
}

function expectNoClassicCookies(): void {
  const c = cookies();
  for (const name of CLASSIC_COOKIE_NAMES) expect(c).not.toHaveProperty(name);
}

describe('classic sign-in handoff cookies (M8 PR 2)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_CLASSIC_HANDOFF', 'true');
  });

  afterEach(() => {
    setSession(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("pins classic's cookie names (packages/webapp authentication.reducer.ts and auth-session.ts)", () => {
    expect([...CLASSIC_COOKIE_NAMES].sort()).toEqual(
      ['authenticated_user_id', 'organization_id', 'tenant_id', 'token'].sort(),
    );
  });

  it('writes the classic cookies on sign-in', () => {
    setSession(api);
    expect(cookies()).toMatchObject({
      token: api.token,
      organization_id: 'org-a',
      tenant_id: '4',
      authenticated_user_id: '9',
    });
  });

  it('rewrites the token on a token swap and drops a missing tenant id', () => {
    setSession(api);
    setSession({ ...api, token: 'new-token', organizationId: 'org-b', tenantId: undefined });
    const c = cookies();
    expect(c.token).toBe('new-token');
    expect(c.organization_id).toBe('org-b');
    expect(c).not.toHaveProperty('tenant_id');
  });

  it('clears the classic cookies on sign-out', () => {
    setSession(api);
    signOut();
    expectNoClassicCookies();
  });

  it('leaves the classic cookies alone for a sample-data session', () => {
    setSession(DEMO_SESSION);
    expectNoClassicCookies();
  });

  it('writes nothing when the build leaves VITE_CLASSIC_HANDOFF off (the default)', () => {
    vi.stubEnv('VITE_CLASSIC_HANDOFF', 'false');
    setSession(api);
    expectNoClassicCookies();
    vi.stubEnv('VITE_CLASSIC_HANDOFF', '');
    setSession({ ...api, token: 'other' });
    expectNoClassicCookies();
  });

  it('still clears the classic cookies on sign-out with the handoff off', () => {
    setSession(api);
    expect(cookies().token).toBe(api.token);
    vi.stubEnv('VITE_CLASSIC_HANDOFF', 'false');
    signOut();
    expectNoClassicCookies();
  });

  it('writes the cookies on module load for a stored API session', async () => {
    localStorage.setItem('evenbooks.session', JSON.stringify(api));
    vi.resetModules();
    await import('./session');
    expect(cookies()).toMatchObject({ token: api.token, organization_id: 'org-a' });
  });

  it('marks the cookies Secure on https, SameSite=Lax and path / always', () => {
    const writes: string[] = [];
    vi.spyOn(document, 'cookie', 'set').mockImplementation((v: string) => {
      writes.push(v);
    });

    writeClassicCookies(api);
    expect(writes).toHaveLength(4);
    for (const w of writes) {
      expect(w).toContain('; Path=/; SameSite=Lax');
      expect(w).not.toContain('Secure');
    }

    writes.length = 0;
    vi.stubGlobal('location', { ...window.location, protocol: 'https:' });
    writeClassicCookies(api);
    expect(writes).toHaveLength(4);
    for (const w of writes) expect(w).toMatch(/; Path=\/; SameSite=Lax; Secure$/);
  });
});
