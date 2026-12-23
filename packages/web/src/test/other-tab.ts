import type { Session } from '@/lib/auth/session';

/**
 * Stores (or, with null, removes) the session the way another tab would. `event: false`: this tab has not received
 * the storage event yet.
 */
export function otherTabStores(session: Session | null, { event = true } = {}): void {
  const key = 'evenbooks.session';
  if (session) localStorage.setItem(key, JSON.stringify(session));
  else localStorage.removeItem(key);
  if (event) window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
}
