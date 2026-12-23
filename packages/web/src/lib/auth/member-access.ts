/**
 * Companies the engine has refused with MEMBER_INACTIVE (the company deactivated this person). Any request can
 * be the first to say so, so the API client records it here and the app shows the "no access" page.
 */
import { useSyncExternalStore } from 'react';
import { subscribeSession } from './session';

const inactive = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function markMemberInactive(organizationId: string): void {
  if (inactive.has(organizationId)) return;
  inactive.add(organizationId);
  changed();
}

export function resetMemberAccess(): void {
  if (!inactive.size) return;
  inactive.clear();
  changed();
}

// Signing in again or switching company checks afresh.
subscribeSession(resetMemberAccess);

export function useMemberInactive(organizationId: string | undefined): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => Boolean(organizationId) && inactive.has(organizationId!),
  );
}
