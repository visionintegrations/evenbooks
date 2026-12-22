/**
 * Pure rules of the P4d vendor credit form (design/p4-credits-paid-at-sale.md, "Web"): form values, checks, the
 * mapping to the data-source input, and the Apply to bills / Record a refund dialogs. Integer cents throughout.
 */
import type { Account, BillSummary } from '@/data/types';
import type { VendorCreditInput, VendorCreditRefundInput } from '@/data/vendor-credits';
import { todayIso } from '@/lib/dates';
import { parseMoney, type Cents } from '@/lib/money';
import { openBillsOrder } from '@/features/bills/pay-bills';
import {
  lineProblems,
  newCategoryRow,
  newItemRow,
  purchaseTotals,
  toCategoryLines,
  toItemLines,
  type CategoryRow,
  type ItemRow,
} from '@/features/expenses/purchase-lines';

export interface VendorCreditValues {
  vendorId: string;
  date: string;
  refNo: string;
  memo: string;
  locationId: string;
  headerClassId: string;
  categories: CategoryRow[];
  items: ItemRow[];
}

export const blankVendorCredit = (vendorId = '', now = new Date()): VendorCreditValues => ({
  vendorId,
  date: todayIso(now),
  refNo: '',
  memo: '',
  locationId: '',
  headerClassId: '',
  categories: [newCategoryRow(), newCategoryRow()],
  items: [newItemRow(), newItemRow()],
});

export const vendorCreditTotal = (v: Pick<VendorCreditValues, 'categories' | 'items'>): Cents =>
  purchaseTotals(v.categories, v.items).total;

/** Field errors that block saving; empty when the credit can be saved. */
export function vendorCreditProblems(
  v: VendorCreditValues,
  inventory?: (productId: string) => boolean,
): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!v.vendorId) errs.vendorId = 'Choose a vendor';
  if (!v.date) errs.date = 'Enter the date';
  const lines = lineProblems(v.categories, v.items, undefined, { inventory });
  if (lines.length) errs.lines = lines.map((p) => p.message).join('. ');
  return errs;
}

/**
 * Form values → the data-source input. Classes are per line unless set per transaction; billable is not offered on
 * a vendor credit. A blank category description gets the account name (the engine needs one on such lines).
 */
export function toVendorCreditInput(
  v: VendorCreditValues,
  opts: { perTransactionClass: boolean; locationsOn: boolean; accountName: (id: string) => string },
): VendorCreditInput {
  const tags = { headerClassId: v.headerClassId, perTransaction: opts.perTransactionClass, billable: false };
  return {
    vendorId: v.vendorId,
    date: v.date,
    refNo: v.refNo.trim(),
    memo: v.memo.trim(),
    locationId: opts.locationsOn ? v.locationId || null : null,
    categoryLines: toCategoryLines(v.categories, tags, opts.accountName),
    itemLines: toItemLines(v.items, tags),
  };
}

// --- Apply to bills ----------------------------------------------------------------------------------------------

/** The vendor's open bills, oldest first, each taking the credit until it runs out. */
export function defaultApplication(
  bills: BillSummary[],
  vendorId: string,
  remaining: Cents,
): Record<string, Cents> {
  let left = Math.max(remaining, 0);
  const out: Record<string, Cents> = {};
  for (const b of bills.filter((x) => x.vendorId === vendorId && x.balance > 0).sort(openBillsOrder)) {
    const use = Math.min(left, b.balance);
    out[b.id] = use;
    left -= use;
  }
  return out;
}

export function applicationProblems(
  amounts: Record<string, Cents | null>,
  bills: BillSummary[],
  remaining: Cents,
): string[] {
  const out: string[] = [];
  let sum = 0;
  for (const b of bills) {
    const a = amounts[b.id];
    if (a === undefined || a === 0) continue;
    const label = b.billNo ? `Bill ${b.billNo}` : 'A bill';
    if (a === null || a < 0) out.push(`${label}: enter a valid amount.`);
    else if (a > b.balance) out.push(`${label}: the amount is more than its open balance.`);
    else sum += a;
  }
  if (!out.length && sum > remaining) out.push('The amounts add up to more than the credit left.');
  if (!out.length && sum <= 0) out.push('Enter an amount for at least one bill.');
  return out;
}

// --- Record a refund ---------------------------------------------------------------------------------------------

/**
 * Accounts a vendor refund can go into: active bank and cash accounts, never Undeposited Funds (D6; the engine also
 * refuses credit cards for vendor-credit refunds).
 */
export function refundAccounts(accounts: Account[], undepositedIds: Set<string>): Account[] {
  return accounts
    .filter(
      (a) => a.active && (a.accountType === 'bank' || a.accountType === 'cash') && !undepositedIds.has(a.id),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface RefundDraft {
  accountId: string;
  date: string;
  amount: string;
  referenceNo: string;
  description: string;
}

export function refundInput(
  d: RefundDraft,
  remaining: Cents,
): { input: VendorCreditRefundInput | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!d.accountId) errors.accountId = 'Choose the account the money went into';
  if (!d.date) errors.date = 'Enter the refund date';
  const amount = parseMoney(d.amount);
  if (amount === null || amount <= 0) errors.amount = 'Enter the amount refunded';
  else if (amount > remaining) errors.amount = 'The refund is more than the credit left';
  if (Object.keys(errors).length) return { input: null, errors };
  return {
    input: {
      accountId: d.accountId,
      date: d.date,
      amount: amount!,
      referenceNo: d.referenceNo.trim(),
      description: d.description.trim(),
    },
    errors,
  };
}

/** What the role may do (the engine's own checks: Create, Edit to apply, Refund, Delete to void). */
export function vendorCreditAbilities(can: (subject: string, action: string) => boolean) {
  return {
    create: can('VendorCredit', 'Create'),
    apply: can('VendorCredit', 'Edit'),
    refund: can('VendorCredit', 'Refund'),
    void: can('VendorCredit', 'Delete'),
  };
}
