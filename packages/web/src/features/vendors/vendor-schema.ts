/** Vendor form (spec 4.2) values, validation and mapping, plus the Vendors money bar maths. Pure. */
import { z } from 'zod';
import { parseMoney, type Cents } from '@/lib/money';
import { addDays } from '@/lib/dates';
import type {
  Address,
  BillPaymentSummary,
  BillSummary,
  FxSettings,
  VendorDetail,
  VendorInput,
} from '@/data/types';
import { addHome, emptyHomeTotal, type HomeTotal } from '@/features/transactions/txn-fx';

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

/** M8-FX: the money bar totals in home currency, with the foreign amounts left out for want of a stored rate. */
export interface VendorHomeTotals {
  overdue: HomeTotal;
  open: HomeTotal;
  paid: HomeTotal;
}

/**
 * Per-vendor and total money bar figures: Overdue and Open bills (unpaid balances of posted bills; open includes
 * overdue, as in QBO) and Paid (bill payments in the last 30 days).
 *
 * M8-FX slice 4: `byVendor` stays in each vendor's own currency (its page shows it so). `total` adds amounts as they
 * are; `home` is the same total in home currency, each foreign bill or payment converted at its stored rate (the
 * document's currency, else its vendor's); one without a rate is left out and counted as not converted. The money
 * bar shows `home` when multi-currency is on.
 */
export function vendorActivity(
  bills: BillSummary[],
  payments: BillPaymentSummary[],
  today: string,
  fx?: FxSettings | null,
  vendorCurrency: ReadonlyMap<string, string> = new Map(),
): { byVendor: Map<string, VendorActivity>; total: VendorActivity; home: VendorHomeTotals } {
  const byVendor = new Map<string, VendorActivity>();
  const total = blank();
  const home: VendorHomeTotals = {
    overdue: emptyHomeTotal(),
    open: emptyHomeTotal(),
    paid: emptyHomeTotal(),
  };
  const of = (id: string) => {
    let a = byVendor.get(id);
    if (!a) byVendor.set(id, (a = blank()));
    return a;
  };
  const currencyOf = (d: { currency?: string; vendorId: string }) =>
    d.currency ?? vendorCurrency.get(d.vendorId);
  for (const b of bills) {
    if (!b.open || b.balance <= 0) continue;
    const overdue = billOverdue(b, today);
    for (const a of [of(b.vendorId), total]) {
      a.open += b.balance;
      a.openCount += 1;
      if (overdue) {
        a.overdue += b.balance;
        a.overdueCount += 1;
      }
    }
    addHome(home.open, b.balance, currencyOf(b), b.exchangeRate, fx);
    if (overdue) addHome(home.overdue, b.balance, currencyOf(b), b.exchangeRate, fx);
  }
  const since = addDays(today, -30);
  for (const p of payments) {
    if (p.paymentDate < since) continue;
    for (const a of [of(p.vendorId), total]) {
      a.paid += p.amount;
      a.paidCount += 1;
    }
    addHome(home.paid, p.amount, currencyOf(p), p.exchangeRate, fx);
  }
  return { byVendor, total, home };
}

export type VendorSegment = 'overdue' | 'open' | 'paid';

/** Vendors shown under a money-bar segment. */
export function inSegment(a: VendorActivity | undefined, segment: VendorSegment): boolean {
  if (!a) return false;
  return segment === 'overdue' ? a.overdueCount > 0 : segment === 'open' ? a.openCount > 0 : a.paidCount > 0;
}
