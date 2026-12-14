/**
 * Feature detection for Evenbooks engine modules that may not be deployed on every server yet. Cached per
 * session (cleared by `resetCapabilities` when the session changes).
 */
import { ApiError } from '@/lib/api/errors';
import { BUILTIN_TERMS, type PaymentTerm } from '@/lib/terms';
import type { Capabilities } from '../types';
import { bool } from '@/lib/api/normalize';
import { request } from './http';
import { resetSalesDocModules } from './sales-docs';
import { resetPurchaseOrdersEnabled } from './purchase-orders';

interface RawTerm {
  id: number;
  name: string;
  type: 'days' | 'day_of_month';
  dueDays: number | null;
  dayOfMonth: number | null;
  dueNextMonthWithinDays: number | null;
  active: boolean | number;
  isDefault: boolean | number;
}

let termsPromise: Promise<PaymentTerm[] | null> | null = null;

export function mapTerm(t: RawTerm): PaymentTerm {
  return {
    id: String(t.id),
    name: t.name,
    type: t.type === 'day_of_month' ? 'day_of_month' : 'days',
    dueDays: t.dueDays ?? null,
    dayOfMonth: t.dayOfMonth ?? null,
    dueNextMonthWithinDays: t.dueNextMonthWithinDays ?? null,
    active: bool(t.active),
    isDefault: bool(t.isDefault),
  };
}

/**
 * Engine terms, or null when A4 is not installed (404, cached for the session). Any other failure, including a
 * 5xx (module deployed but this company's database not migrated, or a transient error), throws and is not
 * cached, so the next call retries.
 */
function engineTerms(): Promise<PaymentTerm[] | null> {
  termsPromise ??= request<RawTerm[]>('GET', '/api/ob/payment-terms')
    .then((rows) => rows.map(mapTerm))
    .catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      termsPromise = null;
      throw err;
    });
  return termsPromise;
}

const isServerError = (err: unknown) => err instanceof ApiError && err.status >= 500;

/**
 * `customerProfiles`: A4 installed and reachable, so profile fields can be shown and saved.
 * `customerProfilesUnavailable`: A4 answered with a server error; screens show a notice and never write the
 * profile (a hidden field must not overwrite saved data).
 */
export async function capabilities(): Promise<Capabilities> {
  try {
    return { customerProfiles: (await engineTerms()) !== null, customerProfilesUnavailable: false };
  } catch (err) {
    if (isServerError(err)) return { customerProfiles: false, customerProfilesUnavailable: true };
    throw err;
  }
}

/**
 * Engine terms; the built-in list when A4 is not installed, or (read-only) while it answers with a server error.
 * Built-in terms only drive the due date on screen and are never sent to the engine.
 */
export async function paymentTerms(): Promise<PaymentTerm[]> {
  try {
    return (await engineTerms()) ?? BUILTIN_TERMS;
  } catch (err) {
    if (isServerError(err)) return BUILTIN_TERMS;
    throw err;
  }
}

export function resetCapabilities(): void {
  termsPromise = null;
  resetSalesDocModules();
  resetPurchaseOrdersEnabled();
}
