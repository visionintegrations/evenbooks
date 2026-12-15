/**
 * P4d vendor credits (design/p4-credits-paid-at-sale.md, "Web"): the vendor credit form, its applications to bills,
 * its refunds and the rows of the vendor lists. A seam of its own like `sfs()`: `vcs()` picks the sample-data mock
 * or the engine at call time. Integer cents, `YYYY-MM-DD` dates, string ids, like `data/types.ts`.
 */
import { queryOptions } from '@tanstack/react-query';
import type { Cents } from '@/lib/money';
import { mockVendorCredits } from '@/mocks/vendor-credits';
import { engineVendorCredits } from './engine/vendor-credits';
import { isSampleData } from './source';
import type { CategoryLineInput, ItemLineInput } from './types';

export interface VendorCreditInput {
  vendorId: string;
  date: string;
  /** Ref no. (the vendor's credit number); stored as the engine's reference no. */
  refNo: string;
  memo: string;
  locationId: string | null;
  categoryLines: CategoryLineInput[];
  itemLines: ItemLineInput[];
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign credit. */
  exchangeRate?: string;
}

export interface VendorCreditSummary {
  id: string;
  /** The engine's own sequence number. */
  number: string;
  refNo: string;
  date: string;
  vendorId: string;
  vendorName: string;
  total: Cents;
  /** Credit not yet applied to bills or refunded. */
  remaining: Cents;
  voided: boolean;
  /** M8-FX slice 4: currency and stored rate when the engine sent them. */
  currency?: string;
  exchangeRate?: string;
}

export interface VendorCredit extends VendorCreditSummary {
  memo: string;
  locationId: string | null;
  categoryLines: CategoryLineInput[];
  itemLines: ItemLineInput[];
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
}

/** One application of the credit to a bill (a link row: removing it posts nothing). */
export interface VendorCreditApplication {
  id: string;
  billId: string;
  billNo: string;
  amount: Cents;
}

export interface VendorCreditRefund {
  id: string;
  date: string;
  amount: Cents;
  accountId: string;
  referenceNo: string;
  voided: boolean;
}

export interface VendorCreditRefundInput {
  /** Bank or cash account the vendor's money goes into (D6). */
  accountId: string;
  date: string;
  amount: Cents;
  referenceNo: string;
  description: string;
}

export interface VendorCreditsSource {
  vendorCredits(opts?: { vendorId?: string }): Promise<VendorCreditSummary[]>;
  vendorCredit(id: string): Promise<VendorCredit>;
  /** Posts the credit at once (D8: never a draft). */
  createVendorCredit(
    input: VendorCreditInput,
    idempotencyKey: string,
  ): Promise<{ id: string; number: string }>;
  voidVendorCredit(id: string, reason: string): Promise<void>;
  applications(id: string): Promise<VendorCreditApplication[]>;
  /** `idempotencyKey`: one per Apply click, so a retried request cannot apply the credit twice. */
  applyToBills(
    id: string,
    entries: { billId: string; amount: Cents }[],
    idempotencyKey: string,
  ): Promise<void>;
  removeApplication(applicationId: string): Promise<void>;
  refunds(id: string): Promise<VendorCreditRefund[]>;
  /** `idempotencyKey`: one per Save click, so a retried request cannot record the refund twice. */
  recordRefund(id: string, input: VendorCreditRefundInput, idempotencyKey: string): Promise<void>;
  voidRefund(refundId: string, reason: string): Promise<void>;
}

export function vcs(): VendorCreditsSource {
  return isSampleData() ? mockVendorCredits : engineVendorCredits;
}

/** TanStack Query definitions (keys start 'vendor-credits'). */
export const vcq = {
  list: (vendorId?: string) =>
    queryOptions({
      queryKey: ['vendor-credits', 'list', vendorId ?? 'all'],
      queryFn: () => vcs().vendorCredits({ vendorId }),
    }),
  one: (id: string) =>
    queryOptions({ queryKey: ['vendor-credits', 'one', id], queryFn: () => vcs().vendorCredit(id) }),
  applications: (id: string) =>
    queryOptions({
      queryKey: ['vendor-credits', 'applications', id],
      queryFn: () => vcs().applications(id),
    }),
  refunds: (id: string) =>
    queryOptions({ queryKey: ['vendor-credits', 'refunds', id], queryFn: () => vcs().refunds(id) }),
};

/** Keys a vendor credit save, apply, refund or void invalidates. */
export const VENDOR_CREDIT_KEYS = [
  ['vendor-credits'],
  ['bills'],
  ['bill-payments'],
  ['accounts'],
  ['vendors'],
  ['list-totals'],
] as const;
