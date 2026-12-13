/** Vendor form (spec 4.2) values, validation and mapping, plus the Vendors money bar maths. Pure. */
import { z } from 'zod';
import { parseMoney, type Cents } from '@/lib/money';
import { addDays } from '@/lib/dates';
import type { Address, BillPaymentSummary, BillSummary, VendorDetail, VendorInput } from '@/data/types';

const addressSchema = z.object({
  line1: z.string(),
  line2: z.string(),
  city: z.string(),
  state: z.string(),
  postcode: z.string(),
  country: z.string(),
});

export const vendorSchema = z
  .object({
    salutation: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    company: z.string(),
    displayName: z.string().trim().min(1, 'Enter a vendor display name').max(191, 'That name is too long'),
    email: z.string().trim().email('Enter a valid email').or(z.literal('')),
    phone: z.string(),
    mobile: z.string(),
    website: z.string(),
    note: z.string(),
    accountNo: z.string().max(255),
    currency: z.string().min(3),
    billing: addressSchema,
    openingBalance: z.string(),
    openingBalanceAt: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!v.openingBalance.trim()) return;
    const c = parseMoney(v.openingBalance);
    if (c === null || c < 0)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['openingBalance'],
        message: 'Enter an opening balance of zero or more',
      });
    else if (c > 0 && !v.openingBalanceAt)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['openingBalanceAt'],
        message: 'Enter the as-of date',
      });
  });
export type VendorFormValues = z.infer<typeof vendorSchema>;

const emptyAddress = { line1: '', line2: '', city: '', state: '', postcode: '', country: '' };

export function emptyVendor(currency = 'USD', today = ''): VendorFormValues {
  return {
    salutation: '',
    firstName: '',
    lastName: '',
    company: '',
    displayName: '',
    email: '',
    phone: '',
    mobile: '',
    website: '',
    note: '',
    accountNo: '',
    currency,
    billing: { ...emptyAddress },
    openingBalance: '',
    openingBalanceAt: today,
  };
}

export function vendorToForm(v: VendorDetail): VendorFormValues {
  const billing = { ...emptyAddress };
  for (const [k, val] of Object.entries(v.billing)) if (val) billing[k as keyof typeof billing] = val;
  return {
    ...emptyVendor(v.currency),
    salutation: v.salutation ?? '',
    firstName: v.firstName ?? '',
    lastName: v.lastName ?? '',
    company: v.company ?? '',
    displayName: v.displayName,
    email: v.email ?? '',
    phone: v.phone ?? '',
    mobile: v.mobile ?? '',
    website: v.website ?? '',
    note: v.note ?? '',
    accountNo: v.accountNo ?? '',
    billing,
  };
}

/** QBO fills the display name from the company, else first + last, until the user edits it. */
export function suggestDisplayName(v: Pick<VendorFormValues, 'company' | 'firstName' | 'lastName'>): string {
  return v.company.trim() || [v.firstName.trim(), v.lastName.trim()].filter(Boolean).join(' ');
}

export function formToVendorInput(v: VendorFormValues): VendorInput {
  const billing = Object.fromEntries(Object.entries(v.billing).map(([k, val]) => [k, val.trim()])) as Address;
  return {
    salutation: v.salutation.trim(),
    firstName: v.firstName.trim(),
    lastName: v.lastName.trim(),
    company: v.company.trim(),
    displayName: v.displayName.trim(),
    email: v.email.trim(),
    phone: v.phone.trim(),
    mobile: v.mobile.trim(),
    website: v.website.trim(),
    note: v.note,
    accountNo: v.accountNo.trim(),
    currency: v.currency,
    billing,
    openingBalance: v.openingBalance.trim() ? parseMoney(v.openingBalance) : null,
    openingBalanceAt: v.openingBalanceAt,
  };
}

// --- Money bar ---------------------------------------------------------------------------------------------------

export interface VendorActivity {
  overdue: Cents;
  overdueCount: number;
  open: Cents;
  openCount: number;
  paid: Cents;
  paidCount: number;
}

const blank = (): VendorActivity => ({
  overdue: 0,
  overdueCount: 0,
  open: 0,
  openCount: 0,
  paid: 0,
  paidCount: 0,
});

/** A bill is overdue when it still has a balance and its due date has passed. */
export const billOverdue = (b: BillSummary, today: string) => b.open && b.balance > 0 && b.dueDate < today;

/**
 * Per-vendor and total money bar figures: Overdue and Open bills (unpaid balances of posted bills; open includes
 * overdue, as in QBO) and Paid (bill payments in the last 30 days).
 */
export function vendorActivity(
  bills: BillSummary[],
  payments: BillPaymentSummary[],
  today: string,
): { byVendor: Map<string, VendorActivity>; total: VendorActivity } {
  const byVendor = new Map<string, VendorActivity>();
  const total = blank();
  const of = (id: string) => {
    let a = byVendor.get(id);
    if (!a) byVendor.set(id, (a = blank()));
    return a;
  };
  for (const b of bills) {
    if (!b.open || b.balance <= 0) continue;
    for (const a of [of(b.vendorId), total]) {
      a.open += b.balance;
      a.openCount += 1;
      if (billOverdue(b, today)) {
        a.overdue += b.balance;
        a.overdueCount += 1;
      }
    }
  }
  const since = addDays(today, -30);
  for (const p of payments) {
    if (p.paymentDate < since) continue;
    for (const a of [of(p.vendorId), total]) {
      a.paid += p.amount;
      a.paidCount += 1;
    }
  }
  return { byVendor, total };
}

export type VendorSegment = 'overdue' | 'open' | 'paid';

/** Vendors shown under a money-bar segment. */
export function inSegment(a: VendorActivity | undefined, segment: VendorSegment): boolean {
  if (!a) return false;
  return segment === 'overdue' ? a.overdueCount > 0 : segment === 'open' ? a.openCount > 0 : a.paidCount > 0;
}
