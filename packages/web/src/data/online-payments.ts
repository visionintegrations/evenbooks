/**
 * M7 online payments and the customer portal, signed-in side (design/m7-portal-payments.md): payment settings,
 * per-invoice payment options, invoice share links, customer portal links and payment intents.
 *
 * These need the engine. In sample sessions every call fails with a clear message and the screens hide the
 * features (`useIsSampleData()`), like `sds()` does for estimates.
 */
import { queryOptions } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { request } from './engine/http';
import { isSampleData } from './source';

export type PaymentMethod = 'card' | 'bank';

export interface PaymentProvider {
  id: string;
  label: string;
  enabled: boolean;
  methods: PaymentMethod[];
}

export interface PaymentSettings {
  providers: PaymentProvider[];
  provider: string | null;
  enabled: boolean;
  depositAccountId: string | null;
  depositAccountName: string | null;
  defaultCard: boolean;
  defaultBank: boolean;
  allowPartial: boolean;
  linkDays: number;
}

export type PaymentSettingsInput = Partial<
  Pick<
    PaymentSettings,
    'provider' | 'depositAccountId' | 'defaultCard' | 'defaultBank' | 'allowPartial' | 'linkDays'
  >
>;

/** Which online methods an invoice offers. */
export interface OnlineOptions {
  card: boolean;
  bank: boolean;
  allowPartial: boolean;
}

export interface InvoicePaymentOptions extends OnlineOptions {
  invoiceId: string;
  providerEnabled: boolean;
  /** True when the invoice has its own options (not the company defaults). */
  custom: boolean;
}

export interface ShareLink {
  token: string;
  url: string;
  expiresAt: string | null;
}

export interface PaymentIntent {
  id: string;
  publicRef: string;
  invoiceId: string | null;
  customerId: string | null;
  provider: string;
  providerRef: string | null;
  method: PaymentMethod | null;
  amount: number;
  currencyCode: string;
  status: string;
  paymentReceivedId: string | null;
  needsReview: boolean;
  createdAt: string;
}

const sampleError = () =>
  new ApiError('Sign in to a company to use online payments; sample data does not include them.', 404);

async function engine<T>(fn: () => Promise<T>): Promise<T> {
  if (isSampleData()) throw sampleError();
  return fn();
}

const idStr = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

export function mapSettings(raw: Partial<PaymentSettings> & Record<string, unknown>): PaymentSettings {
  return {
    providers: (raw.providers ?? []).map((p) => ({
      id: String(p.id),
      label: p.label ?? String(p.id),
      enabled: Boolean(p.enabled),
      methods: (p.methods ?? []).filter((m): m is PaymentMethod => m === 'card' || m === 'bank'),
    })),
    provider: idStr(raw.provider),
    enabled: Boolean(raw.enabled),
    depositAccountId: idStr(raw.depositAccountId),
    depositAccountName: raw.depositAccountName ?? null,
    defaultCard: Boolean(raw.defaultCard),
    defaultBank: Boolean(raw.defaultBank),
    allowPartial: Boolean(raw.allowPartial),
    linkDays: Number(raw.linkDays ?? 30) || 30,
  };
}

export const onlinePayments = {
  settings: () =>
    engine(async () =>
      mapSettings(await request<Record<string, unknown>>('GET', '/api/ob/payments/settings')),
    ),
  saveSettings: (input: PaymentSettingsInput) =>
    engine(async () =>
      mapSettings(
        await request<Record<string, unknown>>('PUT', '/api/ob/payments/settings', {
          body: {
            ...input,
            ...(input.depositAccountId ? { depositAccountId: Number(input.depositAccountId) } : {}),
          },
        }),
      ),
    ),
  invoiceOptions: (invoiceId: string) =>
    engine(async () => {
      const r = await request<Record<string, unknown>>('GET', '/api/ob/invoices/{id}/payment-options', {
        path: { id: invoiceId },
      });
      return {
        invoiceId: String(r.invoiceId ?? invoiceId),
        providerEnabled: Boolean(r.providerEnabled),
        card: Boolean(r.card),
        bank: Boolean(r.bank),
        allowPartial: Boolean(r.allowPartial),
        custom: Boolean(r.custom),
      } satisfies InvoicePaymentOptions;
    }),
  saveInvoiceOptions: (invoiceId: string, options: Partial<OnlineOptions>) =>
    engine(() =>
      request<unknown>('PUT', '/api/ob/invoices/{id}/payment-options', {
        path: { id: invoiceId },
        body: options,
      }),
    ),
  createInvoiceLink: (invoiceId: string, expiryDate?: string) =>
    engine(() =>
      request<ShareLink>('POST', '/api/ob/invoices/{id}/share-link', {
        path: { id: invoiceId },
        body: expiryDate ? { expiryDate } : {},
      }),
    ),
  revokeInvoiceLink: (invoiceId: string) =>
    engine(() => request<unknown>('DELETE', '/api/ob/invoices/{id}/share-link', { path: { id: invoiceId } })),
  createPortalLink: (customerId: string, expiryDate?: string) =>
    engine(() =>
      request<ShareLink>('POST', '/api/ob/customers/{id}/portal-link', {
        path: { id: customerId },
        body: expiryDate ? { expiryDate } : {},
      }),
    ),
  revokePortalLink: (customerId: string) =>
    engine(() =>
      request<unknown>('DELETE', '/api/ob/customers/{id}/portal-link', { path: { id: customerId } }),
    ),
  intents: (filter: { invoiceId?: string; paymentReceivedId?: string } = {}) =>
    engine(async () => {
      const r = await request<{ data?: (PaymentIntent & Record<string, unknown>)[] }>(
        'GET',
        '/api/ob/payments/intents',
        { query: { invoice_id: filter.invoiceId, payment_received_id: filter.paymentReceivedId } },
      );
      return (r.data ?? []).map((i) => ({
        ...i,
        id: String(i.id),
        invoiceId: idStr(i.invoiceId),
        customerId: idStr(i.customerId),
        paymentReceivedId: idStr(i.paymentReceivedId),
      }));
    }),
};

export const opq = {
  settings: () =>
    queryOptions({ queryKey: ['online-payments', 'settings'], queryFn: onlinePayments.settings }),
  invoiceOptions: (invoiceId: string) =>
    queryOptions({
      queryKey: ['online-payments', 'invoice', invoiceId],
      queryFn: () => onlinePayments.invoiceOptions(invoiceId),
    }),
  intents: (filter: { invoiceId?: string; paymentReceivedId?: string } = {}) =>
    queryOptions({
      queryKey: ['online-payments', 'intents', filter.invoiceId ?? '', filter.paymentReceivedId ?? ''],
      queryFn: () => onlinePayments.intents(filter),
      staleTime: 30_000,
    }),
};
