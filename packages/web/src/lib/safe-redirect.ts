const FALLBACK = '/dashboard';

/**
 * Turn an untrusted `?redirect=` value into a same-origin path, or the dashboard.
 * Resolving against the current origin and comparing origins rejects protocol-relative
 * (`//evil.example`), backslash (`/\evil.example`), absolute and `javascript:` values.
 */
export function safeRedirect(redirect: unknown, origin: string = window.location.origin): string {
  if (typeof redirect !== 'string' || redirect === '') return FALLBACK;
  try {
    const url = new URL(redirect, origin);
    if (url.origin !== origin) return FALLBACK;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return FALLBACK;
  }
}
