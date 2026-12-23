import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from '@bigcapital/sdk-ts/schema';
import { endSession } from '@/lib/auth/end-session';
import { markMemberInactive } from '@/lib/auth/member-access';
import { getSession } from '@/lib/auth/session';
import { NOTICES } from '@/lib/auth/two-step';

/**
 * Typed engine API client. Paths and bodies are checked against the OpenAPI spec generated from the
 * engine (`shared/sdk-ts`). Every path in the spec starts with `/api`, so the base URL is same-origin and
 * Vite proxies `/api` to the engine in dev.
 *
 * Note: the engine serialises responses in snake_case (a global interceptor), while the generated DTO
 * types are camelCase. Read responses through the small normalisers next to each call until the SDK
 * types are regenerated to match the wire format.
 */
export const api = createClient<paths>({
  // Absolute same-origin base (Request() needs an absolute URL outside the browser, e.g. in tests).
  baseUrl: globalThis.location?.origin ?? '',
  // Resolve fetch at call time so tests (and future instrumentation) can replace it.
  fetch: (request) => globalThis.fetch(request),
});

/**
 * 401s that refuse a password or code typed again to confirm an action, not the session. The caller shows its own
 * message and the user tries again.
 */
const REENTRY_CODES = new Set(['REAUTH_FAILED']);

const authMiddleware: Middleware = {
  onRequest({ request }) {
    const session = getSession();
    if (session?.mode === 'api') {
      request.headers.set('authorization', `Bearer ${session.token}`);
      // A call for another of the user's companies (retrying a new company's build) names it itself; every other
      // call goes to the open company.
      if (!request.headers.get('organization-id'))
        request.headers.set('organization-id', session.organizationId);
    }
    return request;
  },
  async onResponse({ response, request }) {
    if (
      response.status === 403 &&
      currentTokenOf(request) &&
      (await errorCode(response)) === 'MEMBER_INACTIVE'
    ) {
      const organizationId = request.headers.get('organization-id');
      if (organizationId) markMemberInactive(organizationId);
    }
    if (response.status !== 401) return response;
    // Only a 401 for the token in use now ends the session. A request sent with an older token (for example, one
    // still in flight when a password change swapped in a new token) is answered as is.
    const token = currentTokenOf(request);
    if (!token) return response;
    // M8: a revoked session (sign out everywhere, two-step turned off or reset, password reset) or a company that
    // now requires two-step ends this session wherever it happens; the sign-in page says why.
    const code = await errorCode(response);
    if (code && REENTRY_CODES.has(code)) return response;
    if (code === 'SESSION_REVOKED' || code === 'TWO_FACTOR_SETUP_REQUIRED') {
      endSession(token, code === 'SESSION_REVOKED' ? NOTICES.revoked : NOTICES.setupRequired);
      return response;
    }
    // Any other 401 outside the auth routes (an expired token) ends the session; `RequireSession` then
    // opens /login. Auth routes answer 401 for a wrong code or an expired sign-in, which is not a sign-out.
    if (!new URL(request.url).pathname.startsWith('/api/auth/')) endSession(token);
    return response;
  },
};

api.use(authMiddleware);

/** The signed-in session's token when the request carried it; null when it was sent with another one. */
function currentTokenOf(request: Request): string | null {
  const session = getSession();
  if (session?.mode !== 'api') return null;
  return request.headers.get('authorization') === `Bearer ${session.token}` ? session.token : null;
}

/** The engine's error code (`code` or `errors[0].type`) from a JSON error body, without consuming it. */
async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { code?: unknown; errors?: Array<{ type?: unknown }> };
    const code = body?.code ?? body?.errors?.[0]?.type;
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}
