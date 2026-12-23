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
import { ApiError, parseApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';
import { withClassicDefaults } from './classic-features';

export type ObPath =
  | '/api/invite/join/{token}'
  | '/api/ob/payment-terms'
  | '/api/ob/payment-terms/{id}'
  | '/api/ob/customers/{id}/profile'
  | '/api/ob/customers/{id}/credit-check'
  | '/api/ob/dimensions/settings'
  | '/api/ob/classes'
  | '/api/ob/locations'
  | '/api/ob/classes/{id}'
  | '/api/ob/locations/{id}'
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
  | '/api/ob/fiscal-year'
  // Added after the last SDK regeneration.
  | '/api/ob/estimates/statuses'
  | '/api/ob/estimates/{id}/memo'
  | '/api/ob/recurring-transactions'
  | '/api/ob/recurring-transactions/reminders'
  | '/api/ob/recurring-transactions/{id}'
  | '/api/ob/recurring-transactions/{id}/pause'
  | '/api/ob/recurring-transactions/{id}/resume'
  | '/api/ob/recurring-transactions/{id}/use'
  | '/api/ob/recurring-transactions/{id}/run'
  | '/api/ob/tie-out/context'
  | '/api/ob/tie-out/runs'
  | '/api/ob/tie-out/runs/{id}'
  | '/api/ob/tie-out/runs/{id}/mappings'
  | '/api/ob/tie-out/runs/{id}/export.csv'
  | '/api/ob/sales-tax/agencies'
  | '/api/ob/sales-tax/agencies/{id}'
  | '/api/ob/sales-tax/agencies/{id}/periods'
  | '/api/ob/sales-tax/agencies/{id}/periods/file'
  | '/api/ob/sales-tax/agencies/{id}/periods/unfile'
  | '/api/ob/sales-tax/rates'
  | '/api/ob/sales-tax/rates/{taxRateId}/agency'
  | '/api/ob/sales-tax/combined-rates'
  | '/api/ob/sales-tax/combined-rates/{id}'
  | '/api/ob/sales-tax/liability'
  | '/api/ob/sales-tax/payments'
  | '/api/ob/sales-tax/payments/{id}/void'
  | '/api/ob/sales-tax/adjustments'
  | '/api/ob/reports/transactions'
  | '/api/ob/reports/profit-loss-by-contact'
  | '/api/ob/reports/contact-summary'
  | '/api/ob/reports/open-documents'
  | '/api/ob/reports/document-list'
  | '/api/ob/reports/profit-loss-by-dimension'
  | '/api/ob/saved-reports'
  | '/api/ob/sales-tax/liability'
  | '/api/ob/saved-reports/{id}'
  // M2 opening balances.
  | '/api/ob/migration/opening-balances'
  | '/api/ob/migration/opening-balances/dry-run'
  // M7.4c budgets.
  | '/api/ob/budgets'
  | '/api/ob/budgets/{id}'
  | '/api/ob/budgets/{id}/copy'
  | '/api/ob/budgets/{id}/grid'
  | '/api/ob/reports/budget-overview'
  | '/api/ob/reports/budget-vs-actuals'
  // M1 QuickBooks Online CSV import (Team Ops, features/import).
  | '/api/ob/migration/qbo/{resource}/dry-run'
  | '/api/ob/migration/qbo/{resource}/commit'
  // M7-3a 1099 tracking.
  | '/api/ob/vendors/{id}/tax-profile'
  | '/api/ob/1099/boxes'
  | '/api/ob/1099/account-boxes'
  | '/api/ob/reports/1099-summary'
  | '/api/ob/reports/1099-detail'
  | '/api/ob/reports/1099-summary/export'
  // M7.4a custom fields.
  | '/api/ob/custom-fields'
  | '/api/ob/custom-fields/{id}'
  | '/api/ob/custom-fields/{id}/deactivate'
  | '/api/ob/custom-fields/{id}/reactivate'
  | '/api/ob/custom-field-values'
  | '/api/ob/custom-field-values/{entityType}/{entityId}'
  // M7.2 projects, time and labor cost (design/m7-projects-time-web.md).
  | '/api/ob/projects'
  | '/api/ob/projects/settings'
  | '/api/ob/projects/{id}'
  | '/api/ob/projects/{id}/status'
  | '/api/ob/projects/{id}/summary'
  | '/api/ob/projects/{id}/transactions'
  | '/api/ob/employees'
  | '/api/ob/employees/{id}'
  | '/api/ob/employees/{id}/deactivate'
  | '/api/ob/employees/{id}/reactivate'
  | '/api/ob/cost-rates/{workerType}/{workerId}'
  | '/api/ob/time-activities'
  | '/api/ob/time-activities/{id}'
  | '/api/ob/timesheets'
  | '/api/ob/project-reports/project-profitability'
  | '/api/ob/project-reports/time-activities'
  // M7-3b billable expenses.
  | '/api/ob/billable/settings'
  | '/api/ob/billable-charges'
  | '/api/ob/billable-charges/{id}'
  // M7.4d custom report builder (design/m7-report-builder.md).
  | '/api/ob/reports/custom/fields'
  | '/api/ob/reports/custom/run'
  | '/api/ob/reports/custom/validate'
  | '/api/ob/report-groups'
  | '/api/ob/report-groups/{id}'
  // M7-3d mileage (design/m7-po-1099-mileage.md).
  | '/api/ob/vehicles'
  | '/api/ob/vehicles/{id}'
  | '/api/ob/trips'
  | '/api/ob/trips/{id}'
  | '/api/ob/mileage-rates'
  | '/api/ob/mileage-rates/{id}'
  | '/api/ob/mileage-settings'
  | '/api/ob/reports/mileage-deduction'
  // M7 online payments and the customer portal.
  | '/api/ob/payments/settings'
  | '/api/ob/payments/intents'
  | '/api/ob/invoices/{id}/payment-options'
  | '/api/ob/invoices/{id}/share-link'
  | '/api/ob/customers/{id}/portal-link'
  // M7.4e report email schedules (design/m7-scheduled-reports.md).
  | '/api/ob/report-schedules'
  | '/api/ob/report-schedules/settings'
  | '/api/ob/report-schedules/{id}'
  | '/api/ob/report-schedules/{id}/pause'
  | '/api/ob/report-schedules/{id}/resume'
  | '/api/ob/report-schedules/{id}/send-now'
  | '/api/ob/report-schedules/{id}/runs'
  | '/api/ob/report-schedules/{id}/preview'
  // M7d online payment refunds and fees.
  | '/api/ob/payments/intents/{id}/refund'
  | '/api/ob/payments/intents/{id}/refunds'
  | '/api/ob/payments/intents/{id}/fees'
  // M7-3c purchase orders.
  | '/api/ob/purchase-orders'
  | '/api/ob/purchase-orders/{id}'
  | '/api/ob/purchase-orders/{id}/close'
  | '/api/ob/purchase-orders/{id}/reopen'
  | '/api/ob/bills'
  | '/api/ob/bills/{id}'
  | '/api/ob/bills/{id}/purchase-orders'
  | '/api/ob/expenses'
  | '/api/ob/expenses/{id}'
  | '/api/ob/expenses/{id}/purchase-orders'
  | '/api/ob/reports/open-purchase-orders'
  // M7.4b bill approvals (Team Ops, features/bill-approvals).
  | '/api/ob/bill-approvals'
  | '/api/ob/bill-approvals/settings'
  | '/api/ob/bills/{id}/approvals'
  | '/api/ob/bills/{id}/submit-for-approval'
  | '/api/ob/bills/{id}/approve'
  | '/api/ob/bills/{id}/reject'
  | '/api/ob/bills/{id}/withdraw'
  // M7e: fee void and invoice views.
  | '/api/ob/payments/fees/{id}/void'
  | '/api/ob/invoices/views'
  // M8 P3 send and print (Team Ops, features/send).
  | '/api/ob/mail/status'
  | '/api/ob/sent-mails'
  | '/api/ob/customers/{id}/statement/mail'
  // M8 P2 money movement (design/m8-p2-money-movement.md).
  | '/api/ob/transfers'
  | '/api/ob/credit-card-credits'
  | '/api/ob/credit-card-credits/{id}'
  | '/api/ob/credit-card-credits/{id}/void'
  // P4b/P4c refund receipts and payment details (design/p4-credits-paid-at-sale.md).
  | '/api/ob/refund-receipts'
  | '/api/ob/refund-receipts/{id}'
  | '/api/ob/refund-receipts/{id}/void'
  | '/api/ob/payment-details/{type}/{id}'
  // M8 P7 attachments (Team Ops, features/attachments).
  | '/api/ob/attachments'
  | '/api/ob/attachments/status'
  | '/api/ob/attachments/file'
  | '/api/ob/attachments/link'
  | '/api/ob/attachments/unlink'
  // M8 P5 change password (design/m8-p5-users-profile.md).
  | '/api/ob/auth/password'
  // P4d credits applied with the payment (ob/CreditApplications) and A5 customer credits.
  | '/api/ob/receive-payment'
  | '/api/ob/pay-bills'
  | '/api/ob/customers/{id}/credits'
  // M8 P8 inventory qty adjustment and form style preview (design/m8-p8-inventory-styles.md).
  | '/api/ob/inventory-adjustments'
  | '/api/ob/form-styles/preview'
  // M8-FX multi-currency (design/m8-fx-multi-currency.md).
  | '/api/ob/fx/settings'
  | '/api/ob/fx/settings/enable'
  | '/api/ob/fx/rates'
  | '/api/ob/fx/rates/{id}'
  | '/api/ob/fx/rates/resolve'
  | '/api/ob/fx/payments/received/open-invoices'
  | '/api/ob/fx/payments/paid/open-bills'
  | '/api/ob/fx/payments/received/preview'
  | '/api/ob/fx/payments/paid/preview'
  | '/api/ob/fx/reports/realized-gain-loss'
  | '/api/ob/fx/reports/unrealized-gain-loss'
  | '/api/ob/fx/revaluations'
  | '/api/ob/fx/revaluations/{id}/void'
  | '/api/ob/feedback'
  | '/api/ob/feedback/status'
  | '/api/ob/system/companies'
  | '/api/ob/system/status'
  | '/api/ob/system/company-creation'
  | '/api/ob/system/app-name'
  | '/api/ob/system/companies/{id}/suspend'
  | '/api/ob/system/companies/{id}/reactivate'
  | '/api/ob/system/feedback'
  | '/api/ob/system/feedback/{id}/resend'
  | '/api/ob/system/mail'
  | '/api/ob/system/mail/test'
  | '/api/ob/system/people'
  | '/api/ob/system/companies/{id}/roles'
  | '/api/ob/system/people/{id}/companies'
  | '/api/ob/system/people/{id}/companies/{companyId}'
  | '/api/ob/system/people/{id}/companies/{companyId}/remove'
  | '/api/ob/system/people/{id}/deactivate'
  | '/api/ob/system/people/{id}/activate'
  | '/api/ob/system/people/{id}/default-company';

export type EnginePath = keyof paths | ObPath;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RequestOpts {
  path?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Send to this company of the signed-in user instead of the open one (the session's). */
  organizationId?: string;
}

type UntypedCall = (
  url: string,
  init: {
    params?: { path?: unknown; query?: unknown };
    body?: unknown;
    headers?: Record<string, string>;
    parseAs?: 'blob' | 'text';
  },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

/** Calls the engine and returns the camelised JSON body; throws `ApiError` on a non-2xx response. */
export async function request<T>(method: Method, url: EnginePath, opts: RequestOpts = {}): Promise<T> {
  const call = (api as unknown as Record<Method, UntypedCall>)[method];
  const query = opts.query
    ? Object.fromEntries(Object.entries(opts.query).filter(([, v]) => v !== undefined))
    : undefined;
  // P10a: companies with the classic branches / warehouses feature on get the primary ones filled in.
  const body =
    opts.body !== undefined
      ? await withClassicDefaults(method, url, opts.body, opts.path, (u, path) =>
          request('GET', u as EnginePath, path ? { path } : {}),
        )
      : undefined;
  const headers = opts.organizationId
    ? { ...opts.headers, 'organization-id': opts.organizationId }
    : opts.headers;
  const { data, error, response } = await call(url, {
    params: { path: opts.path, query },
    ...(body !== undefined ? { body } : {}),
    ...(headers ? { headers } : {}),
  });
  if (!response.ok) throw parseApiError(response.status, error);
  return camelize<T>(data);
}

const cleanQuery = (query?: RequestOpts['query']) =>
  query ? Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)) : undefined;

/** GET a binary response (PDFs; pass `Accept: application/pdf` for engine forms). A 503 means the PDF service is down. */
export async function requestBlob(url: EnginePath, opts: Omit<RequestOpts, 'body'> = {}): Promise<Blob> {
  const call = (api as unknown as Record<Method, UntypedCall>).GET;
  const { data, error, response } = await call(url, {
    params: { path: opts.path, query: cleanQuery(opts.query) },
    ...(opts.headers ? { headers: opts.headers } : {}),
    parseAs: 'blob',
  });
  if (!response.ok) {
    if (response.status === 503) throw new ApiError('The PDF service is unavailable. Try again later.', 503);
    throw parseApiError(response.status, error);
  }
  return data as Blob;
}

/** POST and return the body as text (the form style preview answers `text/html`). */
export async function requestText(url: EnginePath, body: unknown): Promise<string> {
  const call = (api as unknown as Record<Method, UntypedCall>).POST;
  const { data, error, response } = await call(url, { params: {}, body, parseAs: 'text' });
  if (!response.ok) {
    let parsed: unknown = error;
    try {
      if (typeof error === 'string') parsed = JSON.parse(error);
    } catch {
      parsed = undefined;
    }
    throw parseApiError(response.status, parsed);
  }
  return String(data ?? '');
}

/**
 * Calls a public (no sign-in) engine endpoint: plain fetch, no auth or organization header, and a 401 never
 * signs anyone out. Used by the customer's estimate acceptance page.
 */
export async function publicRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await globalThis.fetch(
    new Request(new URL(path, globalThis.location?.origin ?? 'http://127.0.0.1').toString(), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!response.ok) throw parseApiError(response.status, json);
  return camelize<T>(json);
}
