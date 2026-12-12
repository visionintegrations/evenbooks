import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from '@bigcapital/sdk-ts/schema';
import { getSession, signOut } from '@/lib/auth/session';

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

const authMiddleware: Middleware = {
  onRequest({ request }) {
    const session = getSession();
    if (session?.mode === 'api') {
      request.headers.set('authorization', `Bearer ${session.token}`);
      request.headers.set('organization-id', session.organizationId);
    }
    return request;
  },
  onResponse({ response, request }) {
    // An expired or revoked token signs the user out; the route guard then sends them to /login.
    if (response.status === 401 && !new URL(request.url).pathname.startsWith('/api/auth/')) {
      signOut();
    }
    return response;
  },
};

api.use(authMiddleware);
