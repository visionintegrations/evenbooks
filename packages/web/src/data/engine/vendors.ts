/**
 * Engine vendors for the Vendors list, detail page and form (`/api/vendors`, `/api/contacts/:id/(in)activate`),
 * and bill payments for the transaction lists (`/api/bill-payments`).
 */
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import { todayIso } from '@/lib/dates';
import type { Address, BillPaymentSummary, Vendor, VendorDetail, VendorInput } from '../types';
import { LIST_LIMIT } from '../types';
import { docFxFields } from '@/features/currencies/doc-fx';
import { baseCurrency } from './catalog';
import { request } from './http';
import { mapVendor, type RawVendor } from './purchases';

interface RawVendorDetail extends RawVendor {
  salutation?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  website?: string | null;
  note?: string | null;
  code?: string | null;
  billingAddressCountry?: string | null;
}

async function fetchVendorRows(inactive: boolean): Promise<RawVendor[]> {
  const res = await request<{ data: RawVendor[] }>('GET', '/api/vendors', {
    query: { page: 1, page_size: LIST_LIMIT, ...(inactive ? { inactive_mode: true } : {}) },
  });
  return res.data ?? [];
}

/** Every vendor, active and inactive (the engine lists them separately), sorted by name. */
export async function listAllVendors(): Promise<Vendor[]> {
  const [active, inactive, home] = await Promise.all([
    fetchVendorRows(false),
    fetchVendorRows(true),
    baseCurrency().catch(() => ''),
  ]);
  const byId = new Map<string, Vendor>();
  for (const r of [...active, ...inactive]) byId.set(String(r.id), mapVendor(r, home));
  return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** `home`: the company's home currency, used when the engine gives the vendor no currency code. */
export function mapVendorDetail(r: RawVendorDetail, home = ''): VendorDetail {
  const billing: Address = {
    line1: str(r.billingAddress1),
    line2: str(r.billingAddress2),
    city: str(r.billingAddressCity),
    state: str(r.billingAddressState),
    postcode: str(r.billingAddressPostcode),
    country: str(r.billingAddressCountry),
  };
  return {
    ...mapVendor(r, home),
    // The detail endpoint's closing balance includes the opening balance.
    openBalance: toCents(r.closingBalance ?? r.balance),
    salutation: str(r.salutation),
    firstName: str(r.firstName),
    lastName: str(r.lastName),
    phone: str(r.workPhone),
    mobile: str(r.personalPhone),
    website: str(r.website),
    note: str(r.note),
    accountNo: str(r.code),
    billing,
  };
}

export async function getVendor(id: string): Promise<VendorDetail> {
  const [raw, home] = await Promise.all([
    request<RawVendorDetail>('GET', '/api/vendors/{id}', { path: { id } }),
    baseCurrency().catch(() => ''),
  ]);
  return mapVendorDetail(raw, home);
}

/** Body for POST/PUT /api/vendors (`CreateVendorDto` / `EditVendorDto`). */
export function vendorBody(input: VendorInput, isNew: boolean): Record<string, unknown> {
  const a = input.billing;
  const body: Record<string, unknown> = {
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
    code: input.accountNo.trim(),
    billingAddress1: a.line1 ?? '',
    billingAddress2: a.line2 ?? '',
    billingAddressCity: a.city ?? '',
    billingAddressState: a.state ?? '',
    billingAddressPostcode: a.postcode ?? '',
    billingAddressCountry: a.country ?? '',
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

export async function saveVendor(id: string | null, input: VendorInput): Promise<{ id: string }> {
  const body = vendorBody(input, id === null);
  const saved = id
    ? await request<{ id: number }>('PUT', '/api/vendors/{id}', { path: { id }, body })
    : await request<{ id: number }>('POST', '/api/vendors', { body });
  return { id: String(saved.id ?? id) };
}

export async function setVendorActive(id: string, active: boolean): Promise<void> {
  await request('PATCH', active ? '/api/contacts/{id}/activate' : '/api/contacts/{id}/inactivate', {
    path: { id },
  });
}

interface RawBillPayment {
  id: number;
  paymentNumber?: string | null;
  reference?: string | null;
  vendorId: number;
  vendor?: { displayName?: string } | null;
  paymentDate: string;
  paymentAccount?: { name?: string } | null;
  amount: number;
  currencyCode?: string | null;
  exchangeRate?: number | string | null;
}

export async function listBillPayments(): Promise<BillPaymentSummary[]> {
  const res = await request<{ data: RawBillPayment[] }>('GET', '/api/bill-payments', {
    query: { page: 1, page_size: LIST_LIMIT },
  });
  return (res.data ?? []).map((p) => ({
    id: String(p.id),
    paymentNo: str(p.paymentNumber) ?? str(p.reference) ?? '',
    vendorId: String(p.vendorId),
    vendorName: p.vendor?.displayName ?? '',
    paymentDate: p.paymentDate.slice(0, 10),
    paymentAccountName: p.paymentAccount?.name ?? '',
    amount: toCents(p.amount),
    ...docFxFields(p),
  }));
}
