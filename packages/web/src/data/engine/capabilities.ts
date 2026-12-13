/**
 * Feature detection for Evenbooks engine modules that may not be deployed on every server yet. Cached per
 * session (cleared by `resetCapabilities` when the session changes).
 */
import { ApiError } from '@/lib/api/errors';
import { BUILTIN_TERMS, type PaymentTerm } from '@/lib/terms';
import type { Capabilities } from '../types';
import { bool } from '@/lib/api/normalize';
import { request } from './http';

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
 * Engine terms, or null when A4 is unavailable: a 404 (module not deployed; cached) or a server error (the
 * module is deployed but this company's database has not run its migration; not cached, so it is retried).
 * Either way the screens fall back to engine behaviour, as the A4 design does server-side.
 */
function engineTerms(): Promise<PaymentTerm[] | null> {
  termsPromise ??= request<RawTerm[]>('GET', '/api/ob/payment-terms')
    .then((rows) => rows.map(mapTerm))
    .catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      termsPromise = null;
      if (err instanceof ApiError && err.status >= 500) return null;
      throw err;
    });
  return termsPromise;
}

export async function capabilities(): Promise<Capabilities> {
  return { customerProfiles: (await engineTerms()) !== null };
}

export async function paymentTerms(): Promise<PaymentTerm[]> {
  return (await engineTerms()) ?? BUILTIN_TERMS;
}

export function resetCapabilities(): void {
  termsPromise = null;
}
