/**
 * Settings screens: the organization (`/api/organization`), engine preferences (`/api/settings`), A4 preferred
 * invoice terms (`/api/ob/payment-terms/:id`) and A2 categories (`/api/ob/dimensions/settings`).
 */
import { ApiError } from '@/lib/api/errors';
import { bool, str } from '@/lib/api/normalize';
import type { CompanySettings, CompanySettingsInput, DimensionSettings, Preferences } from '../types';
import { resetCapabilities } from './capabilities';
import { request } from './http';

interface RawOrgMeta {
  name?: string | null;
  industry?: string | null;
  taxNumber?: string | null;
  location?: string | null;
  baseCurrency?: string | null;
  fiscalYear?: string | null;
  dateFormat?: string | null;
  timezone?: string | null;
  address?: {
    address1?: string | null;
    address2?: string | null;
    city?: string | null;
    stateProvince?: string | null;
    postalCode?: string | null;
    phone?: string | null;
  } | null;
}

export function mapCompany(m: RawOrgMeta): CompanySettings {
  const a = m.address ?? {};
  return {
    name: m.name ?? '',
    industry: str(m.industry) ?? '',
    taxNumber: str(m.taxNumber) ?? '',
    location: m.location ?? '',
    baseCurrency: m.baseCurrency ?? 'USD',
    fiscalYear: (m.fiscalYear ?? 'january').toLowerCase(),
    dateFormat: m.dateFormat ?? 'MM/DD/yyyy',
    timezone: m.timezone ?? '',
    address: {
      address1: str(a.address1) ?? '',
      address2: str(a.address2) ?? '',
      city: str(a.city) ?? '',
      stateProvince: str(a.stateProvince) ?? '',
      postalCode: str(a.postalCode) ?? '',
      phone: str(a.phone) ?? '',
    },
  };
}

export async function getCompanySettings(): Promise<CompanySettings> {
  const org = await request<{ metadata?: RawOrgMeta }>('GET', '/api/organization/current');
  return mapCompany(org.metadata ?? {});
}

/** PUT /api/organization with only the changed fields (`UpdateOrganizationDto`; all optional). */
export async function saveCompanySettings(input: CompanySettingsInput): Promise<void> {
  const body: Record<string, unknown> = { ...input };
  if (input.name !== undefined) body.name = input.name.trim();
  await request('PUT', '/api/organization', { body });
}

interface RawSetting {
  key: string;
  group: string;
  value: unknown;
}

/** Where each preference lives in `/api/settings`. Only these keys are ever sent (unknown groups answer 500). */
export const PREFERENCE_KEYS: Record<keyof Preferences, { group: string; key: string }> = {
  accountingBasis: { group: 'organization', key: 'accounting_basis' },
  invoiceAutoNumber: { group: 'sales_invoices', key: 'auto_increment' },
  invoicePrefix: { group: 'sales_invoices', key: 'number_prefix' },
  invoiceNextNumber: { group: 'sales_invoices', key: 'next_number' },
  invoiceMessage: { group: 'sales_invoices', key: 'customer_notes' },
  invoiceTermsAndConditions: { group: 'sales_invoices', key: 'terms_conditions' },
  estimateAutoNumber: { group: 'sales_estimates', key: 'auto_increment' },
  estimatePrefix: { group: 'sales_estimates', key: 'number_prefix' },
  estimateNextNumber: { group: 'sales_estimates', key: 'next_number' },
  estimateMessage: { group: 'sales_estimates', key: 'customer_notes' },
  estimateTermsAndConditions: { group: 'sales_estimates', key: 'terms_conditions' },
  receiptAutoNumber: { group: 'sales_receipts', key: 'auto_increment' },
  receiptPrefix: { group: 'sales_receipts', key: 'number_prefix' },
  receiptNextNumber: { group: 'sales_receipts', key: 'next_number' },
  receiptMessage: { group: 'sales_receipts', key: 'receipt_message' },
  receiptTermsAndConditions: { group: 'sales_receipts', key: 'terms_conditions' },
  creditMemoAutoNumber: { group: 'credit_note', key: 'auto_increment' },
  creditMemoPrefix: { group: 'credit_note', key: 'number_prefix' },
  creditMemoNextNumber: { group: 'credit_note', key: 'next_number' },
  creditMemoMessage: { group: 'credit_note', key: 'customer_notes' },
  creditMemoTermsAndConditions: { group: 'credit_note', key: 'terms_conditions' },
  expensePaymentAccountId: { group: 'expenses', key: 'preferred_payment_account' },
  billPaymentAccountId: { group: 'bill_payments', key: 'withdrawal_account' },
  accountNumbersRequired: { group: 'accounts', key: 'account_code_required' },
  accountNumbersUnique: { group: 'accounts', key: 'account_code_unique' },
  itemIncomeAccountId: { group: 'items', key: 'preferred_sell_account' },
  itemCostAccountId: { group: 'items', key: 'preferred_cost_account' },
  itemInventoryAccountId: { group: 'items', key: 'preferred_inventory_account' },
};

export function mapPreferences(rows: RawSetting[]): Preferences {
  const get = (k: keyof Preferences) => {
    const { group, key } = PREFERENCE_KEYS[k];
    return rows.find((r) => r.group === group && r.key === key)?.value;
  };
  const text = (k: keyof Preferences, fallback = '') => {
    const v = get(k);
    return v === null || v === undefined ? fallback : String(v);
  };
  const idOrNull = (k: keyof Preferences) => {
    const v = get(k);
    return v === null || v === undefined || v === '' ? null : String(v);
  };
  // Auto-numbering is off unless the engine stores it on (AutoIncrementOrders.service.ts reads a missing value as false).
  const auto = (k: keyof Preferences) => {
    const v = get(k);
    return v === undefined || v === null ? false : bool(v);
  };
  // Engine defaults (AccountsSettings.service.ts): numbers optional, unique when given.
  const required = get('accountNumbersRequired');
  const unique = get('accountNumbersUnique');
  return {
    accountingBasis: get('accountingBasis') === 'cash' ? 'cash' : 'accrual',
    invoiceAutoNumber: auto('invoiceAutoNumber'),
    invoicePrefix: text('invoicePrefix'),
    invoiceNextNumber: text('invoiceNextNumber'),
    invoiceMessage: text('invoiceMessage'),
    invoiceTermsAndConditions: text('invoiceTermsAndConditions'),
    estimateAutoNumber: auto('estimateAutoNumber'),
    estimatePrefix: text('estimatePrefix'),
    estimateNextNumber: text('estimateNextNumber'),
    estimateMessage: text('estimateMessage'),
    estimateTermsAndConditions: text('estimateTermsAndConditions'),
    receiptAutoNumber: auto('receiptAutoNumber'),
    receiptPrefix: text('receiptPrefix'),
    receiptNextNumber: text('receiptNextNumber'),
    receiptMessage: text('receiptMessage'),
    receiptTermsAndConditions: text('receiptTermsAndConditions'),
    creditMemoAutoNumber: auto('creditMemoAutoNumber'),
    creditMemoPrefix: text('creditMemoPrefix'),
    creditMemoNextNumber: text('creditMemoNextNumber'),
    creditMemoMessage: text('creditMemoMessage'),
    creditMemoTermsAndConditions: text('creditMemoTermsAndConditions'),
    expensePaymentAccountId: idOrNull('expensePaymentAccountId'),
    billPaymentAccountId: idOrNull('billPaymentAccountId'),
    accountNumbersRequired: required === undefined || required === null ? false : bool(required),
    accountNumbersUnique: unique === undefined || unique === null ? true : bool(unique),
    itemIncomeAccountId: idOrNull('itemIncomeAccountId'),
    itemCostAccountId: idOrNull('itemCostAccountId'),
    itemInventoryAccountId: idOrNull('itemInventoryAccountId'),
  };
}

export async function getPreferences(): Promise<Preferences> {
  const rows = await request<RawSetting[] | { settings: RawSetting[] }>('GET', '/api/settings');
  // Keys arrive camelised by the normaliser, values untouched; the group/key strings stay snake_case.
  return mapPreferences(Array.isArray(rows) ? rows : (rows.settings ?? []));
}

/** Body for PUT /api/settings: `{ options: [{ group, key, value }] }` for the changed preferences only. */
export function preferencesBody(patch: Partial<Preferences>): { options: RawSetting[] } {
  const options = (Object.keys(patch) as (keyof Preferences)[]).map((k) => {
    const v = patch[k];
    const value = k.endsWith('AccountId') ? (v ? Number(v) : null) : v;
    return { ...PREFERENCE_KEYS[k], value };
  });
  return { options };
}

export async function savePreferences(patch: Partial<Preferences>): Promise<void> {
  await request('PUT', '/api/settings', { body: preferencesBody(patch) });
}

interface RawTerm {
  id: number;
  name: string;
  type: string;
  dueDays: number | null;
  dayOfMonth: number | null;
  dueNextMonthWithinDays: number | null;
  active: boolean | number;
  isDefault: boolean | number;
}

const termBody = (t: RawTerm, isDefault: boolean) => ({
  name: t.name,
  type: t.type,
  ...(t.type === 'day_of_month'
    ? { dayOfMonth: t.dayOfMonth, dueNextMonthWithinDays: t.dueNextMonthWithinDays }
    : { dueDays: t.dueDays ?? 0 }),
  active: bool(t.active),
  isDefault,
});

/**
 * Preferred invoice terms (A4): marks one term as the company default (the engine clears the others), or clears
 * the current default when `termId` is null. The PUT needs the whole term, so the list is read first.
 */
export async function setDefaultTerm(termId: string | null): Promise<void> {
  const terms = await request<RawTerm[]>('GET', '/api/ob/payment-terms');
  const target = termId ? terms.find((t) => String(t.id) === termId) : terms.find((t) => bool(t.isDefault));
  if (!target) return;
  await request('PUT', '/api/ob/payment-terms/{id}', {
    path: { id: target.id },
    body: termBody(target, termId !== null),
  });
  resetCapabilities();
}

interface RawDimSettings {
  trackClasses?: boolean | number;
  trackLocations?: boolean | number;
  classAssignment?: string;
  locationLabel?: string;
}

/** A2 settings, or null when A2 is not installed (404). */
export async function getDimensionSettings(): Promise<DimensionSettings | null> {
  try {
    const s = await request<RawDimSettings>('GET', '/api/ob/dimensions/settings');
    return {
      trackClasses: bool(s.trackClasses),
      classPerTransaction: s.classAssignment === 'per_transaction',
      trackLocations: bool(s.trackLocations),
      locationLabel: s.locationLabel || 'Location',
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export async function saveDimensionSettings(s: DimensionSettings): Promise<void> {
  await request('PUT', '/api/ob/dimensions/settings', {
    body: {
      trackClasses: s.trackClasses,
      trackLocations: s.trackLocations,
      classAssignment: s.classPerTransaction ? 'per_transaction' : 'per_line',
      locationLabel: s.locationLabel,
    },
  });
}
