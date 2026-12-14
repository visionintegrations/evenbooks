import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { setSession } from '@/lib/auth/session';
import { useViewBeacon, VIEW_BEACON_DELAY_MS } from './use-view-beacon';

let visibility: DocumentVisibilityState = 'visible';
const fetchMock = vi.fn();

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useViewBeacon (M7e V1/V2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    setSession(null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setSession(null);
  });

  const path = '/api/ob/public/invoices/tok1/viewed';

  it('posts once, after the delay, when the page is visible, with no auth when signed out', () => {
    const { rerender } = renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe(path);
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(init.headers).toEqual({});
    rerender();
    setVisibility('hidden');
    setVisibility('visible');
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits for a hidden page to become visible, then sends once', () => {
    visibility = 'hidden';
    renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    setVisibility('visible');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when unmounted before the delay or while still hidden', () => {
    const first = renderHook(() => useViewBeacon(path));
    first.unmount();
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS * 2);
    visibility = 'hidden';
    const second = renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS * 2);
    second.unmount();
    setVisibility('visible');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the bearer token and organization only when the browser has a signed-in session', () => {
    setSession({ mode: 'api', token: 'jwt1', organizationId: 'org1', email: 'a@example.com' });
    renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({
      Authorization: 'Bearer jwt1',
      'organization-id': 'org1',
    });
  });

  it('sends no auth for a sample-data (demo) session', () => {
    setSession({ mode: 'demo', token: 'demo', organizationId: 'demo-org', email: 'a@example.com' });
    renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({});
  });

  it('never throws when the request fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    renderHook(() => useViewBeacon(path));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS);
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a path', () => {
    renderHook(() => useViewBeacon(null));
    vi.advanceTimersByTime(VIEW_BEACON_DELAY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
