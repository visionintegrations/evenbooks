/** Engine customers: `/api/customers` plus the A4 profile at `/api/ob/customers/:id/profile`. */
import { ApiError, errorMessage } from '@/lib/api/errors';
import { bool, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type { Address, Customer, CustomerDetail, CustomerInput, CustomerProfile, ListTotals } from '../types';
import { LIST_LIMIT } from '../types';
import { request } from './http';
import { capabilities } from './capabilities';
import { baseCurrency } from './catalog';
import { fetchInvoiceRows, fetchPaymentRows, pageTotal } from './invoices';
import { addDays, todayIso } from '@/lib/dates';

/** Camelised engine customer (only the fields we read). */
export interface RawCustomer {
  id: number;
  displayName: string;
  companyName?: string | null;
  salutation?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  workPhone?: string | null;
  personalPhone?: string | null;
  website?: string | null;
  note?: string | null;
  active?: boolean | number;
  currencyCode?: string;
  customerType?: string;
  contactType?: string;
  balance?: number | string | null;
  closingBalance?: number | string | null;
  billingAddress1?: string | null;
  billingAddress2?: string | null;
  billingAddressCity?: string | null;
  billingAddressState?: string | null;
  billingAddressPostcode?: string | null;
  billingAddressCountry?: string | null;
  shippingAddress1?: string | null;
  shippingAddress2?: string | null;
  shippingAddressCity?: string | null;
  shippingAddressState?: string | null;
  shippingAddressPostcode?: string | null;
  shippingAddressCountry?: string | null;
}

interface RawProfile {
  paymentTermId: number | null;
  parentCustomerId: number | null;
  billWithParent: boolean;
  taxExempt: boolean;
  taxExemptReason: string | null;
  taxExemptionDetails: string | null;
  creditLimit: number | null;
  depth: number;
  subCustomerIds: number[];
  openBalanceWithSubCustomers: number;
  availableCredit: number | null;
}

const address = (r: RawCustomer, kind: 'billing' | 'shipping'): Address => {
  const g = (k: string) => str((r as unknown as Record<string, unknown>)[`${kind}Address${k}`]);
  return {
    line1: g('1'),
    line2: g('2'),
    city: g('City'),
    state: g('State'),
    postcode: g('Postcode'),
    country: g('Country'),
  };
};

/** Multi-line display form: street lines, "City, ST 12345", country. */
export function formatAddress(a: Address): string {
  const cityLine = [a.city, [a.state, a.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [a.line1, a.line2, cityLine, a.country].filter(Boolean).join('\n');
}

const contactTypeLabel = (t?: string) =>
  t === 'individual' ? 'Individual' : t === 'business' ? 'Business' : t;

/** `home`: the company's home currency, used when the engine gives the customer no currency code. */
export function mapCustomer(r: RawCustomer, home = ''): Customer {
  return {
    id: String(r.id),
    displayName: r.displayName,
    company: str(r.companyName),
    email: str(r.email),
    phone: str(r.workPhone) ?? str(r.personalPhone),
    billingAddress: formatAddress(address(r, 'billing')),
    customerType: contactTypeLabel(r.customerType ?? r.contactType),
    openBalance: toCents(r.closingBalance ?? r.balance),
    overdueBalance: 0,
    estimates: 0,
    unbilled: 0,
    recentlyPaid: 0,
    active: r.active === undefined ? true : bool(r.active),
    currency: r.currencyCode || home,
  };
}

export function mapProfile(p: RawProfile): CustomerProfile {
  return {
    termId: p.paymentTermId ? String(p.paymentTermId) : null,
    parentId: p.parentCustomerId ? String(p.parentCustomerId) : null,
    billWithParent: bool(p.billWithParent),
    taxExempt: bool(p.taxExempt),
    taxExemptReason: p.taxExemptReason ?? null,
    taxExemptionDetails: p.taxExemptionDetails ?? null,
    creditLimit: p.creditLimit === null || p.creditLimit === undefined ? null : toCents(p.creditLimit),
    depth: p.depth ?? 0,
    subCustomerIds: (p.subCustomerIds ?? []).map(String),
    openBalanceWithSubCustomers: toCents(p.openBalanceWithSubCustomers),
    availableCredit:
      p.availableCredit === null || p.availableCredit === undefined ? null : toCents(p.availableCredit),
  };
}

interface ListResponse<T> {
  data: T[];
}

async function fetchCustomerRows(inactive: boolean): Promise<RawCustomer[]> {
  const res = await request<ListResponse<RawCustomer>>('GET', '/api/customers', {
    query: { page: 1, page_size: LIST_LIMIT, ...(inactive ? { inactive_mode: true } : {}) },
  });
  return res.data ?? [];
}

async function customerTotal(inactive: boolean): Promise<number> {
  const res = await request<{ pagination?: { total?: number } }>('GET', '/api/customers', {
    query: { page: 1, page_size: 1, ...(inactive ? { inactive_mode: true } : {}) },
  });
  return res.pagination?.total ?? 0;
}

/** Engine totals for the list screens' "showing the first N" notice. */
export async function listTotals(): Promise<ListTotals> {
  const [active, inactive, invoices, payments, salesReceipts, creditMemos] = await Promise.all([
    customerTotal(false),
    customerTotal(true),
    pageTotal('/api/sale-invoices'),
    pageTotal('/api/payments-received'),
    // P4c lists: a failure here only hides their notice (the list query reports its own error).
    pageTotal('/api/sale-receipts').catch(() => 0),
    pageTotal('/api/credit-notes').catch(() => 0),
  ]);
  return { customers: active + inactive, invoices, payments, salesReceipts, creditMemos };
}

export async function listCustomers(): Promise<Customer[]> {
  // The engine lists active and inactive customers separately (inactive_mode).
  const [active, inactive, invoices, payments, home] = await Promise.all([
    fetchCustomerRows(false),
    fetchCustomerRows(true),
    fetchInvoiceRows(undefined, true),
    fetchPaymentRows(),
    baseCurrency().catch(() => ''),
  ]);
  const byId = new Map<string, Customer>();
  for (const r of [...active, ...inactive]) byId.set(String(r.id), mapCustomer(r, home));
  const today = todayIso();
  for (const inv of invoices) {
    const c = byId.get(String(inv.customerId));
    if (c && bool(inv.isOverdue)) c.overdueBalance += toCents(inv.dueAmount);
  }
  const since = addDays(today, -30);
  for (const p of payments) {
    const c = byId.get(String(p.customerId));
    if (c && p.paymentDate >= since) c.recentlyPaid += 1;
  }
  return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export async function getCustomer(id: string): Promise<CustomerDetail> {
  const [raw, caps, home] = await Promise.all([
    request<RawCustomer>('GET', '/api/customers/{id}', { path: { id } }),
    capabilities(),
    baseCurrency().catch(() => ''),
  ]);
  const base = mapCustomer(raw, home);
  let profile: CustomerProfile | null = null;
  // Only a 404 means "A4 not installed"; a server error means the profile exists but can't be read now.
  let profileStatus: CustomerDetail['profileStatus'] = caps.customerProfilesUnavailable
    ? 'unavailable'
    : caps.customerProfiles
      ? 'ok'
      : 'not-installed';
  if (profileStatus === 'ok') {
    try {
      profile = mapProfile(
        await request<RawProfile>('GET', '/api/ob/customers/{id}/profile', { path: { id } }),
      );
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.status === 404) profileStatus = 'not-installed';
      else if (err.status >= 500) profileStatus = 'unavailable';
      else throw err;
    }
  }
  return {
    ...base,
    termId: profile?.termId ?? undefined,
    salutation: str(raw.salutation),
    firstName: str(raw.firstName),
    lastName: str(raw.lastName),
    mobile: str(raw.personalPhone),
    phone: str(raw.workPhone),
    website: str(raw.website),
    note: str(raw.note),
    contactType:
      raw.customerType === 'individual' || raw.contactType === 'individual' ? 'individual' : 'business',
    billing: address(raw, 'billing'),
    shipping: address(raw, 'shipping'),
    profile,
    profileStatus,
  };
}

const addressBody = (a: Address, kind: 'billing' | 'shipping') => ({
  [`${kind}Address1`]: a.line1 ?? '',
  [`${kind}Address2`]: a.line2 ?? '',
  [`${kind}AddressCity`]: a.city ?? '',
  [`${kind}AddressState`]: a.state ?? '',
  [`${kind}AddressPostcode`]: a.postcode ?? '',
  [`${kind}AddressCountry`]: a.country ?? '',
});

/** Body for POST/PUT /api/customers (camelCase; the engine accepts both casings on input). */
export function customerBody(input: CustomerInput, isNew: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    customerType: input.contactType,
    salutation: input.salutation,
    firstName: input.firstName,
    lastName: input.lastName,
    companyName: input.company,
    displayName: input.displayName.trim(),
    email: input.email.trim() || null,
    workPhone: input.phone,
    personalPhone: input.mobile,
    website: input.website,
    note: input.note,
    active: input.active,
    ...addressBody(input.billing, 'billing'),
    ...addressBody(input.shipping, 'shipping'),
  };
  if (isNew) {
    body.currencyCode = input.currency;
    if (input.openingBalance) {
      body.openingBalance = centsToNumber(input.openingBalance);
      body.openingBalanceAt = input.openingBalanceAt || todayIso();
    }
  }
  return body;
}

/** Body for PUT /api/ob/customers/:id/profile. Nulls clear values; ids are numbers on the wire. */
export function profileBody(p: CustomerInput['profile']): Record<string, unknown> {
  return {
    paymentTermId: p.termId ? Number(p.termId) : null,
    parentCustomerId: p.parentId ? Number(p.parentId) : null,
    billWithParent: Boolean(p.parentId) && p.billWithParent,
    taxExempt: p.taxExempt,
    taxExemptReason: p.taxExempt ? p.taxExemptReason : null,
    taxExemptionDetails: p.taxExempt ? p.taxExemptionDetails || null : null,
    creditLimit: p.creditLimit === null ? null : centsToNumber(p.creditLimit),
  };
}

/** Thrown when the customer saved but its A4 profile did not; the form keeps the new id and shows the error. */
export class ProfileSaveError extends ApiError {
  constructor(
    public readonly customerId: string,
    cause: ApiError,
  ) {
    super(cause.message, cause.status, cause.codes, cause.fieldErrors);
    this.name = 'ProfileSaveError';
  }
}

/**
 * Saves the customer, then (when the form showed the profile fields) its A4 profile. The caller decides from
 * what the user saw, not a fresh capability probe, so a transient probe failure can't silently drop edits.
 */
export async function saveCustomer(
  id: string | null,
  input: CustomerInput,
  opts: { saveProfile: boolean },
): Promise<{ id: string }> {
  const body = customerBody(input, id === null);
  const saved = id
    ? await request<{ id: number }>('PUT', '/api/customers/{id}', { path: { id }, body })
    : await request<{ id: number }>('POST', '/api/customers', { body });
  const customerId = String(saved.id ?? id);
  if (opts.saveProfile) {
    try {
      await request('PUT', '/api/ob/customers/{id}/profile', {
        path: { id: customerId },
        body: profileBody(input.profile),
      });
    } catch (err) {
      throw new ProfileSaveError(
        customerId,
        err instanceof ApiError ? err : new ApiError(errorMessage(err), 0),
      );
    }
  }
  return { id: customerId };
}

export async function setCustomerActive(id: string, active: boolean): Promise<void> {
  // PUT /customers/:id needs the required fields, so read the record first.
  const raw = await request<RawCustomer>('GET', '/api/customers/{id}', { path: { id } });
  await request('PUT', '/api/customers/{id}', {
    path: { id },
    body: { displayName: raw.displayName, customerType: raw.customerType ?? 'business', active },
  });
}
