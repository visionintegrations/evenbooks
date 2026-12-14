/**
 * One request helper for every engine call. It goes through the typed openapi-fetch client (`lib/api/client.ts`,
 * so the auth middleware and 401 sign-out apply) and checks the path against the OpenAPI spec at compile time.
 *
 * Request params and bodies are not typed from the spec on purpose: the generated operation types mark the auth
 * headers (added by middleware) and most optional DTO fields as required, and the responses are snake_case while
 * the types are camelCase. Each mapper in this folder owns its wire shape instead, and tests pin it.
 *
 * Evenbooks endpoints (`/api/ob/...`) are not in the generated spec yet; they are listed in `ObPath`.
 */
import type { paths } from '@bigcapital/sdk-ts/schema';
import { api } from '@/lib/api/client';
import { parseApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';

export type ObPath =
  | '/api/ob/payment-terms'
  | '/api/ob/payment-terms/{id}'
  | '/api/ob/customers/{id}/profile'
  | '/api/ob/customers/{id}/credit-check'
  | '/api/ob/dimensions/settings'
  | '/api/ob/classes'
  | '/api/ob/locations'
  | '/api/ob/account-detail-types'
  | '/api/ob/bank-feed/providers'
  | '/api/ob/bank-feed/accounts'
  | '/api/ob/bank-feed/imports'
  | '/api/ob/bank-feed/imports/preview'
  | '/api/ob/bank-feed/transactions'
  | '/api/ob/bank-feed/transactions/accept'
  | '/api/ob/bank-feed/transactions/{id}/matches'
  | '/api/ob/bank-feed/transactions/{id}/add'
  | '/api/ob/bank-feed/transactions/{id}/transfer'
  | '/api/ob/bank-feed/transactions/{id}/match'
  | '/api/ob/bank-feed/transactions/{id}/undo'
  | '/api/ob/bank-feed/postings/{id}'
  | '/api/ob/bank-rules'
  | '/api/ob/bank-rules/test'
  | '/api/ob/bank-rules/{id}/settings'
  | '/api/ob/reconciliations/{id}/adjustments'
  | '/api/ob/reconciliations/{id}/report'
  | '/api/ob/customer-deposits'
  | '/api/ob/customer-deposits/settings'
  | '/api/ob/customer-deposits/{id}'
  | '/api/ob/customer-deposits/{id}/apply'
  | '/api/ob/customer-deposits/{id}/refund'
  | '/api/ob/customer-deposits/{id}/void'
  | '/api/ob/customer-deposit-allocations/{id}/void'
  | '/api/ob/fiscal-year';

export type EnginePath = keyof paths | ObPath;
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface RequestOpts {
  path?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

type UntypedCall = (
  url: string,
  init: { params?: { path?: unknown; query?: unknown }; body?: unknown },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

/** Calls the engine and returns the camelised JSON body; throws `ApiError` on a non-2xx response. */
export async function request<T>(method: Method, url: EnginePath, opts: RequestOpts = {}): Promise<T> {
  const call = (api as unknown as Record<Method, UntypedCall>)[method];
  const query = opts.query
    ? Object.fromEntries(Object.entries(opts.query).filter(([, v]) => v !== undefined))
    : undefined;
  const { data, error, response } = await call(url, {
    params: { path: opts.path, query },
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
  if (!response.ok) throw parseApiError(response.status, error);
  return camelize<T>(data);
}
