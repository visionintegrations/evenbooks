/**
 * Pure pieces of Settings (spec §7): label maps, read-mode display text and the form ↔ patch builders each
 * section uses. No React, no data access.
 */
import type { CompanyAddress, DimensionSettings, Preferences } from '@/data/types';

export const SETTINGS_TABS = [
  { id: 'company', label: 'Company', available: true },
  { id: 'usage', label: 'Usage', available: false },
  { id: 'sales', label: 'Sales', available: true },
  { id: 'expenses', label: 'Expenses', available: true },
  { id: 'payments', label: 'Payments', available: true },
  { id: 'time', label: 'Time', available: false },
  { id: 'advanced', label: 'Advanced', available: true },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];

/** `?tab=` → a tab id; unknown values fall back to Company. */
export function tabFrom(value: string | undefined): SettingsTab {
  return SETTINGS_TABS.find((t) => t.id === value)?.id ?? 'company';
}

export const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

export const monthLabel = (m: string) => (m ? m.charAt(0).toUpperCase() + m.slice(1).toLowerCase() : '');

/** The engine's accepted date formats with an example (31 Dec 2026). */
export const DATE_FORMATS: { value: string; example: string }[] = [
  { value: 'MM/DD/YY', example: '12/31/26' },
  { value: 'DD/MM/YY', example: '31/12/26' },
  { value: 'YY/MM/DD', example: '26/12/31' },
  { value: 'MM/DD/yyyy', example: '12/31/2026' },
  { value: 'DD/MM/yyyy', example: '31/12/2026' },
  { value: 'yyyy/MM/DD', example: '2026/12/31' },
  { value: 'DD MMM YYYY', example: '31 Dec 2026' },
  { value: 'DD MMMM YYYY', example: '31 December 2026' },
  { value: 'MMMM DD, YYYY', example: 'December 31, 2026' },
  { value: 'MMM DD, YYYY', example: 'Dec 31, 2026' },
];

export const dateFormatLabel = (value: string) =>
  DATE_FORMATS.find((f) => f.value === value)?.example ?? value;

export const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Vancouver',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'UTC',
];

/** Time zone choices: the common list plus the company's current zone when it is not in it. */
export function timezoneChoices(current: string): string[] {
  return current && !COMMON_TIMEZONES.includes(current) ? [current, ...COMMON_TIMEZONES] : COMMON_TIMEZONES;
}

export const LOCATION_LABELS = [
  'Business',
  'Department',
  'Division',
  'Location',
  'Property',
  'Store',
  'Territory',
];

export const accountingMethodLabel = (b: Preferences['accountingBasis']) =>
  b === 'cash' ? 'Cash' : 'Accrual';

/** Read-mode address: street lines, then "City, ST ZIP". Empty string when nothing is set. */
export function formatCompanyAddress(a: CompanyAddress): string {
  const cityLine = [a.city, [a.stateProvince, a.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
  return [a.address1, a.address2, cityLine].filter(Boolean).join('\n');
}

/** Read-mode invoice numbering line. */
export function invoiceNumberingLabel(p: Preferences): string {
  if (!p.invoiceAutoNumber) return 'On (you enter each invoice number)';
  const next = `${p.invoicePrefix}${p.invoiceNextNumber}`;
  return next ? `Off (next invoice no. ${next})` : 'Off';
}

export const classAssignmentLabel = (perTransaction: boolean) =>
  perTransaction ? 'One to entire transaction' : 'One to each row in transaction';

export function categoriesSummary(d: DimensionSettings): { classes: string; locations: string } {
  return {
    classes: d.trackClasses ? `On (${classAssignmentLabel(d.classPerTransaction)})` : 'Off',
    locations: d.trackLocations ? `On (label: ${d.locationLabel})` : 'Off',
  };
}

// --- Form ↔ patch builders -----------------------------------------------------------------------------------

export interface CompanyNameForm {
  name: string;
  taxNumber: string;
}

export function companyNameErrors(f: CompanyNameForm): Record<string, string> {
  return f.name.trim() ? {} : { name: 'Enter your company name' };
}

export const companyNamePatch = (f: CompanyNameForm) => ({
  name: f.name.trim(),
  taxNumber: f.taxNumber.trim(),
});

/** Address and phone are one object on the engine, so a section saves the whole address with its part changed. */
export function addressPatch(current: CompanyAddress, change: Partial<CompanyAddress>) {
  const merged = { ...current, ...change };
  return {
    address: Object.fromEntries(
      Object.entries(merged).map(([k, v]) => [k, (v ?? '').trim()]),
    ) as unknown as CompanyAddress,
  };
}

export interface InvoiceNumberingForm {
  custom: boolean;
  prefix: string;
  nextNumber: string;
}

export const invoiceNumberingForm = (p: Preferences): InvoiceNumberingForm => ({
  custom: !p.invoiceAutoNumber,
  prefix: p.invoicePrefix,
  nextNumber: p.invoiceNextNumber,
});

export function invoiceNumberingErrors(f: InvoiceNumberingForm): Record<string, string> {
  if (f.custom) return {};
  return /^\d+$/.test(f.nextNumber.trim()) ? {} : { nextNumber: 'Enter the next number (digits only)' };
}

/** Auto-numbering patch; prefix and next number are only sent when the engine numbers invoices. */
export function invoiceNumberingPatch(f: InvoiceNumberingForm): Partial<Preferences> {
  return f.custom
    ? { invoiceAutoNumber: false }
    : { invoiceAutoNumber: true, invoicePrefix: f.prefix.trim(), invoiceNextNumber: f.nextNumber.trim() };
}

/** G27 "Enable account numbers": on requires a number on every account and keeps numbers unique. */
export function accountNumbersPatch(on: boolean): Partial<Preferences> {
  return on
    ? { accountNumbersRequired: true, accountNumbersUnique: true }
    : { accountNumbersRequired: false };
}

export const accountNumbersLabel = (p: Preferences) => (p.accountNumbersRequired ? 'On' : 'Off');

/** Only the keys whose value changed (so a save never rewrites untouched preferences). */
export function changedPreferences(current: Preferences, next: Partial<Preferences>): Partial<Preferences> {
  return Object.fromEntries(
    (Object.keys(next) as (keyof Preferences)[])
      .filter((k) => next[k] !== current[k])
      .map((k) => [k, next[k]]),
  ) as Partial<Preferences>;
}
