const FALLBACK = '/dashboard';

/**
 * Turn an untrusted `?redirect=` value into a same-origin path, or the dashboard.
 * Resolving against the current origin and comparing origins rejects protocol-relative
 * (`//evil.example`), backslash (`/\evil.example`), absolute and `javascript:` values.
 * The normalised path is checked too: dot segments collapse `/.//evil` or `/a/..//evil` to `//evil`, which
 * a router or a later `location.assign` would read as protocol-relative.
 */
export function safeRedirect(redirect: unknown, origin: string = window.location.origin): string {
  if (typeof redirect !== 'string' || redirect === '') return FALLBACK;
  try {
    const url = new URL(redirect, origin);
    if (url.origin !== origin) return FALLBACK;
    const path = `${url.pathname}${url.search}${url.hash}`;
    if (path.startsWith('//') || path.startsWith('/\\')) return FALLBACK;
    return path;
  } catch {
    return FALLBACK;
  }
}
