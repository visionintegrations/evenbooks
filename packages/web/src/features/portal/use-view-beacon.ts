/**
 * M7e "Viewed" beacon (design/m7e-portal-finish.md V1/V2). A public invoice page tells the engine it was opened by
 * POSTing `.../viewed` once, after it has been visible for a moment. The data GETs record nothing, so mail link
 * scanners that prefetch the URL without running the page, and hidden prerenders, never count as a view.
 */
import { useEffect } from 'react';
import { getSession } from '@/lib/auth/session';

export const VIEW_BEACON_DELAY_MS = 1500;

/**
 * Fire-and-forget POST. When this browser is signed in to Evenbooks, the session's token and company go along (only
 * on this call) so the engine can ignore the company's own staff opening the link. Result and errors are ignored.
 */
export function sendViewBeacon(path: string): void {
  const session = getSession();
  const headers: Record<string, string> =
    session?.mode === 'api' && session.token
      ? { Authorization: `Bearer ${session.token}`, 'organization-id': session.organizationId }
      : {};
  try {
    const url = new URL(path, globalThis.location?.origin ?? 'http://127.0.0.1').toString();
    void globalThis.fetch(url, { method: 'POST', keepalive: true, headers }).catch(() => undefined);
  } catch {
    // Best effort: a view that can't be recorded is not the customer's problem.
  }
}

/**
 * Sends the beacon once per mount: after `VIEW_BEACON_DELAY_MS` if the page is visible, otherwise on the first switch
 * to visible. Nothing is sent if the page unmounts first. `null` sends nothing.
 */
export function useViewBeacon(path: string | null): void {
  useEffect(() => {
    if (!path) return;
    let sent = false;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') send();
    };
    const send = () => {
      if (sent) return;
      sent = true;
      document.removeEventListener('visibilitychange', onVisibility);
      sendViewBeacon(path);
    };
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible') send();
      else document.addEventListener('visibilitychange', onVisibility);
    }, VIEW_BEACON_DELAY_MS);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [path]);
}
