/**
 * M8-FX fx-3b (design/m8-fx-multi-currency.md, "fx-3b web"): the engine's helpers for foreign payments, transfers
 * and deposits. Rate defaults (`/api/ob/fx/rates/resolve`), open documents of one currency
 * (`/api/ob/fx/payments/received/open-invoices`, `/paid/open-bills`) and the realized gain/loss preview
 * (`/api/ob/fx/payments/received/preview`, `/paid/preview`, nothing is written). Wire = snake_case on the way out
 * in queries; bodies use the same camelCase mappers as the saves (never both spellings of a key).
 */
import { ApiError } from '@/lib/api/errors';
import { toCents } from '@/lib/api/normalize';
import { canonicalRate, realizedGainLossFrom } from '@/lib/fx';
import type { FxOpenDocument, FxPaymentKind, FxPaymentPreview, FxPaymentPreviewRequest } from '../types';
import { request } from './http';
import { paymentBody } from './invoices';
import { billPaymentEditBody } from './find-fix';

/**
 * The rate a form pre-fills for `code` on `date`: the latest stored rate on or before it, as canonical text.
 * null when none is stored (`EXCHANGE_RATE_REQUIRED`): the field stays empty and the user types one.
 */
export async function resolveExchangeRate(code: string, date: string): Promise<string | null> {
  try {
    const r = await request<{ rate?: string | number | null }>('GET', '/api/ob/fx/rates/resolve', {
      query: { currency_code: code.toUpperCase(), date },
    });
    return canonicalRate(r.rate) ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.codes.includes('EXCHANGE_RATE_REQUIRED')) return null;
    throw err;
  }
}

interface RawOpenDocument {
  id: number | string;
  number?: string | null;
  date?: string | null;
  dueDate?: string | null;
  total?: string | number | null;
  dueAmount?: string | number | null;
  currencyCode?: string | null;
  exchangeRate?: string | number | null;
  dueAmountHome?: string | number | null;
}

export function mapFxOpenDocument(r: RawOpenDocument): FxOpenDocument {
  return {
    id: String(r.id),
    number: r.number ?? '',
    date: String(r.date ?? '').slice(0, 10),
    dueDate: String(r.dueDate ?? '').slice(0, 10),
    total: toCents(r.total),
    due: toCents(r.dueAmount),
    currency: String(r.currencyCode ?? '').toUpperCase(),
    exchangeRate: canonicalRate(r.exchangeRate ?? 1) ?? '1',
    dueHome: toCents(r.dueAmountHome),
  };
}

/** Open invoices of a customer / bills of a vendor (every vendor when omitted), in one currency when given. */
export async function fxOpenDocuments(
  kind: FxPaymentKind,
  opts: { contactId?: string; currency?: string },
): Promise<FxOpenDocument[]> {
  const contact = opts.contactId ? Number(opts.contactId) : undefined;
  const currency = opts.currency ? opts.currency.toUpperCase() : undefined;
  const rows =
    kind === 'receive'
      ? await request<RawOpenDocument[]>('GET', '/api/ob/fx/payments/received/open-invoices', {
          query: { customer_id: contact, currency_code: currency },
        })
      : await request<RawOpenDocument[]>('GET', '/api/ob/fx/payments/paid/open-bills', {
          query: { vendor_id: contact, currency_code: currency },
        });
  return (Array.isArray(rows) ? rows : []).map(mapFxOpenDocument);
}

/** The preview body: exactly the save body, plus `paymentId` when the payment is being edited. */
export function fxPreviewBody(req: FxPaymentPreviewRequest): Record<string, unknown> {
  const body = req.kind === 'receive' ? paymentBody(req.input) : billPaymentEditBody(req.input);
  return req.paymentId ? { ...body, paymentId: Number(req.paymentId) } : body;
}

/** The realized gain/loss the payment would post (home currency, + = gain). Nothing is saved. */
export async function previewPaymentFx(req: FxPaymentPreviewRequest): Promise<FxPaymentPreview> {
  const r = await request<{
    exchangeRate?: string | number | null;
    currencyCode?: string | null;
    realizedGainLoss?: unknown;
  }>(
    'POST',
    req.kind === 'receive' ? '/api/ob/fx/payments/received/preview' : '/api/ob/fx/payments/paid/preview',
    { body: fxPreviewBody(req) },
  );
  return {
    exchangeRate:
      r.exchangeRate === null || r.exchangeRate === undefined ? null : canonicalRate(r.exchangeRate),
    currency: r.currencyCode ? r.currencyCode.toUpperCase() : null,
    gainLoss: realizedGainLossFrom(r.realizedGainLoss),
  };
}
