import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_COMPANY_KEY, setSession, signOut, type Session } from './session';

const alice: Session = {
  mode: 'api',
  token: 't1',
  organizationId: 'o1',
  userId: 1,
  email: 'alice@example.test',
};
const bob: Session = { mode: 'api', token: 't2', organizationId: 'o2', userId: 2, email: 'bob@example.test' };

describe('pending company name and the session', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setSession(null);
    sessionStorage.clear();
  });

  it('is cleared on sign-out', () => {
    setSession(alice);
    sessionStorage.setItem(PENDING_COMPANY_KEY, 'Acme');
    signOut();
    expect(sessionStorage.getItem(PENDING_COMPANY_KEY)).toBeNull();
  });

  it('is cleared when someone else signs in, kept for the same person', () => {
    setSession(alice);
    sessionStorage.setItem(PENDING_COMPANY_KEY, 'Acme');
    setSession({ ...alice, token: 'fresh' });
    expect(sessionStorage.getItem(PENDING_COMPANY_KEY)).toBe('Acme');
    setSession(bob);
    expect(sessionStorage.getItem(PENDING_COMPANY_KEY)).toBeNull();
  });

  it('survives storage that throws', () => {
    setSession(alice);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => setSession(bob)).not.toThrow();
    expect(() => signOut()).not.toThrow();
  });
});
