import { afterEach, describe, expect, it, vi } from 'vitest';
import { otherTabStores } from '@/test/other-tab';
import {
  getSession,
  PENDING_COMPANY_KEY,
  sessionEndedByEngine,
  setSession,
  signOut,
  startSampleData,
  subscribeSession,
  type Session,
} from './session';
import { endSession } from './end-session';
import { returnPath } from './return-path';
import { keepFreshToken } from './two-step-api';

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

const stored = () => JSON.parse(localStorage.getItem('evenbooks.session') ?? 'null') as Session | null;

describe('the session and other tabs', () => {
  let heard: (Session | null)[] = [];
  let stop = () => {};
  const listen = () => {
    heard = [];
    stop = subscribeSession(() => heard.push(getSession()));
  };
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    setSession(null);
    sessionStorage.clear();
  });

  it('follows a sign-out in another tab', () => {
    setSession(alice);
    sessionStorage.setItem(PENDING_COMPANY_KEY, 'Acme');
    listen();
    otherTabStores(null);
    expect(getSession()).toBeNull();
    expect(heard).toEqual([null]);
    expect(sessionEndedByEngine()).toBe(false);
    expect(sessionStorage.getItem(PENDING_COMPANY_KEY)).toBeNull();
  });

  it('follows storage being cleared', () => {
    setSession(alice);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
    expect(getSession()).toBeNull();
  });

  it('takes over when someone else signs in in another tab', () => {
    setSession(alice);
    listen();
    otherTabStores(bob);
    expect(getSession()).toEqual(bob);
    expect(heard).toEqual([bob]);
  });

  it('never writes to storage while following, so tabs cannot loop', () => {
    setSession(alice);
    const set = vi.spyOn(Storage.prototype, 'setItem');
    otherTabStores(bob);
    otherTabStores({ ...bob, token: 't3' });
    expect(set.mock.calls.filter(([key]) => key === 'evenbooks.session')).toHaveLength(2); // the other tab's own
    expect(stored()?.token).toBe('t3');
  });

  it('takes a new token of the same user without telling listeners', () => {
    setSession(alice);
    listen();
    otherTabStores({ ...alice, token: 'fresh' });
    expect(getSession()).toEqual({ ...alice, token: 'fresh' });
    expect(heard).toEqual([]);
  });

  it('stays on its own company when the same user switches company in another tab', () => {
    setSession(alice);
    listen();
    otherTabStores({ ...alice, organizationId: 'o9' });
    expect(getSession()).toEqual(alice);
    expect(heard).toEqual([]);
  });

  it('ignores other keys', () => {
    setSession(alice);
    listen();
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', storageArea: localStorage }));
    expect(heard).toEqual([]);
  });

  it('an ended token leaves the sign-in another tab stored', () => {
    setSession(alice);
    otherTabStores(bob, { event: false }); // the event has not arrived yet
    endSession(alice.token);
    expect(stored()).toEqual(bob);
    expect(getSession()).toEqual(bob);
  });

  it('an ended token gives way to the same user’s new one', () => {
    setSession(alice);
    otherTabStores({ ...alice, token: 'fresh' }, { event: false });
    endSession(alice.token);
    expect(getSession()?.token).toBe('fresh');
    expect(stored()?.token).toBe('fresh');
  });

  it('an ended token does not end a newer session in the same tab', () => {
    setSession(bob);
    endSession(alice.token);
    expect(getSession()).toEqual(bob);
    endSession(bob.token);
    expect(getSession()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('a token issued to the previous user is not given to the next one', () => {
    setSession(alice);
    otherTabStores(bob);
    keepFreshToken('for-alice', alice);
    expect(getSession()).toEqual(bob);
    keepFreshToken('for-bob', bob);
    expect(stored()?.token).toBe('for-bob');
  });

  it('sample data does not replace a real sign-in stored by another tab', () => {
    setSession(null);
    otherTabStores(alice, { event: false });
    expect(startSampleData()).toBe(false);
    expect(stored()).toEqual(alice);
    otherTabStores(null);
    expect(startSampleData()).toBe(true);
    expect(getSession()?.mode).toBe('demo');
  });
});

describe('where sign-in returns to', () => {
  afterEach(() => {
    setSession(null);
    sessionStorage.clear();
  });

  it('keeps the page for the same user, not for another one', () => {
    setSession(alice);
    endSession(alice.token);
    expect(returnPath('/invoices/7', { ...alice, token: 'fresh', email: 'Alice@example.test' })).toBe(
      '/invoices/7',
    );
    expect(returnPath('/invoices/7', bob)).toBe('/dashboard');
  });

  it('also after a deliberate sign-out, here or in another tab', () => {
    setSession(alice);
    signOut();
    expect(returnPath('/invoices/7', bob)).toBe('/dashboard');
    sessionStorage.clear();
    setSession(alice);
    otherTabStores(null);
    expect(returnPath('/invoices/7', bob)).toBe('/dashboard');
  });

  it('keeps a link opened with nobody signed in before', () => {
    expect(returnPath('/invoices/7', bob)).toBe('/invoices/7');
    expect(returnPath('https://evil.example', bob)).toBe('/dashboard');
  });

  it('falls back to the email when a user id is missing', () => {
    setSession({ ...alice, userId: undefined });
    signOut();
    expect(returnPath('/invoices/7', alice)).toBe('/invoices/7');
    expect(returnPath('/invoices/7', { ...bob, userId: undefined, email: '' })).toBe('/dashboard');
  });
});
