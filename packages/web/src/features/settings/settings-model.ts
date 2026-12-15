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

// --- Sales form numbering and default notes (G39) -----------------------------------------------------------

/** The sales forms whose numbering and default notes live in Settings → Sales. */
export const SALES_DOC_KINDS = ['invoice', 'estimate', 'receipt', 'creditMemo'] as const;
export type SalesDocKind = (typeof SALES_DOC_KINDS)[number];

type PrefKey<T> = { [K in keyof Preferences]: Preferences[K] extends T ? K : never }[keyof Preferences];

export interface SalesDocPrefs {
  /** Singular, lower case ("sales receipt"), for sentences. */
  noun: string;
  /** Plural, capitalised ("Sales receipts"), for headings. */
  plural: string;
  /** Short id used in field ids (`set-est-prefix`). */
  idPart: string;
  auto: PrefKey<boolean>;
  prefix: PrefKey<string>;
  next: PrefKey<string>;
  message: PrefKey<string>;
  terms: PrefKey<string>;
}

export const SALES_DOC_PREFS: Record<SalesDocKind, SalesDocPrefs> = {
  invoice: {
    noun: 'invoice',
    plural: 'Invoices',
    idPart: 'inv',
    auto: 'invoiceAutoNumber',
    prefix: 'invoicePrefix',
    next: 'invoiceNextNumber',
    message: 'invoiceMessage',
    terms: 'invoiceTermsAndConditions',
  },
  estimate: {
    noun: 'estimate',
    plural: 'Estimates',
    idPart: 'est',
    auto: 'estimateAutoNumber',
    prefix: 'estimatePrefix',
    next: 'estimateNextNumber',
    message: 'estimateMessage',
    terms: 'estimateTermsAndConditions',
  },
  receipt: {
    noun: 'sales receipt',
    plural: 'Sales receipts',
    idPart: 'rcpt',
    auto: 'receiptAutoNumber',
    prefix: 'receiptPrefix',
    next: 'receiptNextNumber',
    message: 'receiptMessage',
    terms: 'receiptTermsAndConditions',
  },
  creditMemo: {
    noun: 'credit memo',
    plural: 'Credit memos',
    idPart: 'cm',
    auto: 'creditMemoAutoNumber',
    prefix: 'creditMemoPrefix',
    next: 'creditMemoNextNumber',
    message: 'creditMemoMessage',
    terms: 'creditMemoTermsAndConditions',
  },
};

/**
 * The number a new form starts with: prefix + next number while the engine numbers this form, else blank (the
 * user types one). Blank also when settings are not loaded; the engine then numbers the form on save.
 */
export function nextDocNumber(p: Preferences | undefined, kind: SalesDocKind): string {
  if (!p) return '';
  const k = SALES_DOC_PREFS[kind];
  return p[k.auto] ? `${p[k.prefix]}${p[k.next]}` : '';
}

/** The default message a new form starts with (blank when settings are not loaded). */
export const defaultDocMessage = (p: Preferences | undefined, kind: SalesDocKind): string =>
  p ? p[SALES_DOC_PREFS[kind].message] : '';

/** Read-mode numbering line for one form type. */
export function numberingLabel(p: Preferences, kind: SalesDocKind = 'invoice'): string {
  const { noun } = SALES_DOC_PREFS[kind];
  if (!p[SALES_DOC_PREFS[kind].auto]) return `On (you enter each ${noun} number)`;
  const next = nextDocNumber(p, kind);
  return next ? `Off (next ${noun} no. ${next})` : 'Off';
}

/** Read-mode invoice numbering line. */
export const invoiceNumberingLabel = (p: Preferences) => numberingLabel(p, 'invoice');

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

export const numberingForm = (p: Preferences, kind: SalesDocKind = 'invoice'): InvoiceNumberingForm => {
  const k = SALES_DOC_PREFS[kind];
  return { custom: !p[k.auto], prefix: p[k.prefix], nextNumber: p[k.next] };
};
export const invoiceNumberingForm = (p: Preferences) => numberingForm(p, 'invoice');

export function invoiceNumberingErrors(f: InvoiceNumberingForm): Record<string, string> {
  if (f.custom) return {};
  return /^\d+$/.test(f.nextNumber.trim()) ? {} : { nextNumber: 'Enter the next number (digits only)' };
}

/** Auto-numbering patch; prefix and next number are only sent when the engine numbers the form. */
export function numberingPatch(
  f: InvoiceNumberingForm,
  kind: SalesDocKind = 'invoice',
): Partial<Preferences> {
  const k = SALES_DOC_PREFS[kind];
  return f.custom
    ? { [k.auto]: false }
    : { [k.auto]: true, [k.prefix]: f.prefix.trim(), [k.next]: f.nextNumber.trim() };
}
export const invoiceNumberingPatch = (f: InvoiceNumberingForm) => numberingPatch(f, 'invoice');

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

/**
 * M8-FX "Multi-currency" row: On / Off, or null when the engine has no multi-currency module (the row then says
 * it is not available). `fx` undefined = still loading.
 */
export function multiCurrencyLabel(fx: { enabled: boolean } | null | undefined): string | null {
  if (fx === undefined) return '';
  if (fx === null) return null;
  return fx.enabled ? 'On' : 'Off';
}
