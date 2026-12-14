/**
 * M7d online payments: the refundable list (`/api/ob/payments/intents?refundable=true`), refunds and processing fees
 * of one payment (design/m7d-refunds-fees.md, "API for the web").
 */
import { ApiError } from '@/lib/api/errors';
import { bool, toCents } from '@/lib/api/normalize';
import type { OnlineFee, OnlinePayment, OnlineRefund, OnlineRefundResult } from '../types';
import { request } from './http';

export interface RawIntent {
  id: number;
  status: string;
  paymentReceivedId?: number | null;
  invoiceId?: number | null;
  customerId?: number | null;
  receivedAmount?: number | string | null;
  refundedAmount?: number | string | null;
  refundableAmount?: number | string | null;
  refundState?: string | null;
  feeAmount?: number | string | null;
  feeStatus?: string | null;
  providerEnabled?: boolean | null;
  reviewReason?: string | null;
}

export interface RawRefund {
  id: number;
  amount: number | string;
  status: string;
  kind?: string | null;
  reason?: string | null;
  reviewReason?: string | null;
  source?: string | null;
  refundDate?: string | null;
  createdAt?: string | null;
}

export interface RawFee {
  id: number;
  amount: number | string;
  feeDate: string;
  voidedAt?: string | null;
}

const idOrNull = (v: number | null | undefined) => (v ? String(v) : null);

export function mapIntent(r: RawIntent): OnlinePayment {
  const state = r.refundState === 'partial' || r.refundState === 'full' ? r.refundState : 'none';
  return {
    id: String(r.id),
    paymentReceivedId: idOrNull(r.paymentReceivedId),
    invoiceId: idOrNull(r.invoiceId),
    customerId: idOrNull(r.customerId),
    status: r.status,
    received: toCents(r.receivedAmount ?? 0),
    refunded: toCents(r.refundedAmount ?? 0),
    refundable: toCents(r.refundableAmount ?? 0),
    refundState: state,
    fee: r.feeAmount === null || r.feeAmount === undefined ? null : toCents(r.feeAmount),
    feeStatus: r.feeStatus ?? null,
    // Older engines leave it out: assume configured and let the engine refuse.
    providerEnabled:
      r.providerEnabled === null || r.providerEnabled === undefined ? true : bool(r.providerEnabled),
    reviewReason: r.reviewReason ?? null,
  };
}

export function mapRefund(r: RawRefund): OnlineRefund {
  return {
    id: String(r.id),
    amount: toCents(r.amount),
    status: r.status,
    kind: r.kind ?? null,
    reason: r.reason ?? null,
    reviewReason: r.reviewReason ?? null,
    source: r.source === 'provider' ? 'provider' : 'app',
    refundDate: r.refundDate ? String(r.refundDate).slice(0, 10) : null,
    createdAt: r.createdAt ?? null,
  };
}

export function mapFee(r: RawFee): OnlineFee {
  return {
    id: String(r.id),
    amount: toCents(r.amount),
    feeDate: String(r.feeDate).slice(0, 10),
    voided: Boolean(r.voidedAt),
  };
}

/** Cents to the engine's decimal string ("50.00"). */
export const centsToDecimal = (c: number) =>
  `${Math.trunc(c / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

/** Settled online payments with money left to refund (or a refund in flight). Empty on an engine without M7. */
export async function listOnlinePayments(): Promise<OnlinePayment[]> {
  try {
    const r = await request<{ data: RawIntent[] }>('GET', '/api/ob/payments/intents', {
      query: { refundable: true },
    });
    return (r.data ?? []).map(mapIntent);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return [];
    throw err;
  }
}

export async function refundOnlinePayment(
  intentId: string,
  input: { amount: number; reason: string },
): Promise<OnlineRefundResult> {
  const r = await request<{ data: RawIntent; refund: RawRefund }>(
    'POST',
    '/api/ob/payments/intents/{id}/refund',
    {
      path: { id: intentId },
      body: { amount: centsToDecimal(input.amount), ...(input.reason ? { reason: input.reason } : {}) },
    },
  );
  return { payment: mapIntent(r.data), refund: mapRefund(r.refund) };
}

export async function listOnlineRefunds(intentId: string): Promise<OnlineRefund[]> {
  const r = await request<{ data: RawRefund[] }>('GET', '/api/ob/payments/intents/{id}/refunds', {
    path: { id: intentId },
  });
  return (r.data ?? []).map(mapRefund);
}

export async function listOnlineFees(intentId: string): Promise<OnlineFee[]> {
  const r = await request<{ data: RawFee[] }>('GET', '/api/ob/payments/intents/{id}/fees', {
    path: { id: intentId },
  });
  return (r.data ?? []).map(mapFee);
}
