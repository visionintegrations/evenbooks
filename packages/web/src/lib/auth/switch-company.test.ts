import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSession, setSession, subscribeSession, type Session } from './session';
import { switchCompany, switchedSession } from './switch-company';

const api: Session = {
  mode: 'api',
  token: 'tok',
  organizationId: 'org-a',
  tenantId: 4,
  userId: 9,
  email: 'a@example.test',
};

describe('switch company (G24)', () => {
  afterEach(() => setSession(null));

  it('keeps the sign-in and changes only the company', () => {
    const next = switchedSession(api, 'org-b');
    expect(next).toEqual({
      mode: 'api',
      token: 'tok',
      organizationId: 'org-b',
      userId: 9,
      email: 'a@example.test',
    });
    // The tenant id belonged to the old company.
    expect(next).not.toHaveProperty('tenantId');
  });

  it('returns null for the open company or a sample-data session', () => {
    expect(switchedSession(api, 'org-a')).toBeNull();
    expect(switchedSession({ ...api, mode: 'demo' }, 'org-b')).toBeNull();
    expect(switchedSession(api, '')).toBeNull();
  });

  it('stores the new session and tells session listeners (which clear the query cache)', () => {
    setSession(api);
    const listener = vi.fn();
    const off = subscribeSession(listener);
    expect(switchCompany('org-b')).toBe(true);
    expect(getSession()?.organizationId).toBe('org-b');
    expect(getSession()?.token).toBe('tok');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(switchCompany('org-b')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });
});
