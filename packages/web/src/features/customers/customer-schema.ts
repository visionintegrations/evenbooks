/** Customer form (spec 4.1 "Add customer"): values, validation and mapping to the data-source input. */
import { z } from 'zod';
import { formatMoney, parseMoney } from '@/lib/money';
import type { Address, CustomerDetail, CustomerInput } from '@/data/types';

const addressSchema = z.object({
  line1: z.string(),
  line2: z.string(),
  city: z.string(),
  state: z.string(),
  postcode: z.string(),
  country: z.string(),
});

export const customerSchema = z
  .object({
    id: z.string(),
    salutation: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    company: z.string(),
    displayName: z.string().trim().min(1, 'Enter a customer display name').max(191, 'That name is too long'),
    email: z.string().trim().email('Enter a valid email').or(z.literal('')),
    phone: z.string(),
    mobile: z.string(),
    website: z.string(),
    note: z.string(),
    contactType: z.enum(['business', 'individual']),
    currency: z.string().min(3),
    billing: addressSchema,
    shipping: addressSchema,
    sameAsBilling: z.boolean(),
    openingBalance: z.string(),
    openingBalanceAt: z.string(),
    active: z.boolean(),
    termId: z.string(),
    isSubCustomer: z.boolean(),
    parentId: z.string(),
    billWithParent: z.boolean(),
    taxExempt: z.boolean(),
    taxExemptReason: z.string(),
    taxExemptionDetails: z.string(),
    creditLimit: z.string(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (v.isSubCustomer && !v.parentId) issue('parentId', 'Choose the parent customer');
    if (v.isSubCustomer && v.id && v.parentId === v.id)
      issue('parentId', 'A customer can’t be its own parent');
    if (v.taxExempt && !v.taxExemptReason) issue('taxExemptReason', 'Choose a tax-exempt reason');
    if (v.creditLimit.trim()) {
      const c = parseMoney(v.creditLimit);
      if (c === null || c < 0) issue('creditLimit', 'Enter a credit limit of zero or more');
    }
    if (v.openingBalance.trim() && parseMoney(v.openingBalance) === null)
      issue('openingBalance', 'Enter an amount');
  });
export type CustomerFormValues = z.infer<typeof customerSchema>;

const emptyAddress = { line1: '', line2: '', city: '', state: '', postcode: '', country: '' };
const toForm = (a: Address) => ({
  ...emptyAddress,
  ...Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v ?? ''])),
});
const sameAddress = (a: Address, b: Address) =>
  (['line1', 'line2', 'city', 'state', 'postcode', 'country'] as const).every(
    (k) => (a[k] ?? '') === (b[k] ?? ''),
  );

export function emptyCustomer(currency = 'USD', today = ''): CustomerFormValues {
  return {
    id: '',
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
    contactType: 'business',
    currency,
    billing: { ...emptyAddress },
    shipping: { ...emptyAddress },
    sameAsBilling: true,
    openingBalance: '',
    openingBalanceAt: today,
    active: true,
    termId: '',
    isSubCustomer: false,
    parentId: '',
    billWithParent: false,
    taxExempt: false,
    taxExemptReason: '',
    taxExemptionDetails: '',
    creditLimit: '',
  };
}

export function customerToForm(c: CustomerDetail): CustomerFormValues {
  const p = c.profile;
  return {
    ...emptyCustomer(c.currency),
    id: c.id,
    salutation: c.salutation ?? '',
    firstName: c.firstName ?? '',
    lastName: c.lastName ?? '',
    company: c.company ?? '',
    displayName: c.displayName,
    email: c.email ?? '',
    phone: c.phone ?? '',
    mobile: c.mobile ?? '',
    website: c.website ?? '',
    note: c.note ?? '',
    contactType: c.contactType,
    billing: toForm(c.billing),
    shipping: toForm(c.shipping),
    sameAsBilling: sameAddress(c.billing, c.shipping),
    active: c.active,
    termId: p?.termId ?? '',
    isSubCustomer: Boolean(p?.parentId),
    parentId: p?.parentId ?? '',
    billWithParent: p?.billWithParent ?? false,
    taxExempt: p?.taxExempt ?? false,
    taxExemptReason: p?.taxExemptReason ?? '',
    taxExemptionDetails: p?.taxExemptionDetails ?? '',
    creditLimit: p?.creditLimit === null || p?.creditLimit === undefined ? '' : formatMoney(p.creditLimit),
  };
}

/** Suggested display name while the user types names (QBO fills it from company, else first + last). */
export function suggestDisplayName(
  v: Pick<CustomerFormValues, 'company' | 'firstName' | 'lastName'>,
): string {
  return v.company.trim() || [v.firstName.trim(), v.lastName.trim()].filter(Boolean).join(' ');
}

export function formToCustomerInput(v: CustomerFormValues): CustomerInput {
  const trimAddress = (a: CustomerFormValues['billing']): Address =>
    Object.fromEntries(Object.entries(a).map(([k, val]) => [k, val.trim()])) as Address;
  const billing = trimAddress(v.billing);
  const credit = v.creditLimit.trim() ? parseMoney(v.creditLimit) : null;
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
    contactType: v.contactType,
    currency: v.currency,
    billing,
    shipping: v.sameAsBilling ? billing : trimAddress(v.shipping),
    openingBalance: v.openingBalance.trim() ? parseMoney(v.openingBalance) : null,
    openingBalanceAt: v.openingBalanceAt,
    active: v.active,
    profile: {
      termId: v.termId || null,
      parentId: v.isSubCustomer ? v.parentId || null : null,
      billWithParent: v.isSubCustomer && v.billWithParent,
      taxExempt: v.taxExempt,
      taxExemptReason: v.taxExempt ? v.taxExemptReason || null : null,
      taxExemptionDetails: v.taxExempt ? v.taxExemptionDetails.trim() || null : null,
      creditLimit: credit,
    },
  };
}
