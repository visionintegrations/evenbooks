import type { Session } from './session';

/**
 * Sign-in handoff to the classic app (packages/webapp, served at /classic).
 *
 * Classic reads its session from these cookies at boot (`authentication.reducer.ts`, path `/`, js-cookie), and the
 * server ignores cookies (JWT from the Authorization header only), so copying the web session into them lets
 * `/classic` open signed in without adding a new credential the browser sends on its own. Cookies are shared
 * across ports on one host, so this also works between the 8080 preview and port 80.
 *
 * One way only: signing in or out of classic does not change the web session.
 * See docs/evenbooks/design/m8-web-image.md, decision 9.
 */
export const CLASSIC_COOKIE_NAMES = [
  'token',
  'organization_id',
  'tenant_id',
  'authenticated_user_id',
] as const;

function attributes(): string {
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  return `; Path=/; SameSite=Lax${secure}`;
}

function write(name: string, value: string): void {
  document.cookie = `${name}=${encodeURIComponent(value)}${attributes()}`;
}

function remove(name: string): void {
  document.cookie = `${name}=; Max-Age=0${attributes()}`;
}

/**
 * Writes the classic session cookies for a real (API) session. Session cookies (no expiry): the web app
 * writes them again on every load while its own session lasts. A demo session leaves them alone.
 */
export function writeClassicCookies(session: Session): void {
  if (session.mode !== 'api' || typeof document === 'undefined') return;
  const values: Record<(typeof CLASSIC_COOKIE_NAMES)[number], string | undefined> = {
    token: session.token,
    organization_id: session.organizationId,
    tenant_id: session.tenantId != null ? String(session.tenantId) : undefined,
    authenticated_user_id: session.userId != null ? String(session.userId) : undefined,
  };
  for (const name of CLASSIC_COOKIE_NAMES) {
    const value = values[name];
    if (value) write(name, value);
    else remove(name);
  }
}

/** Removes the classic session cookies (web sign-out signs classic out too). */
export function clearClassicCookies(): void {
  if (typeof document === 'undefined') return;
  for (const name of CLASSIC_COOKIE_NAMES) remove(name);
}
