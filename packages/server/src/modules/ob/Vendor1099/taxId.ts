/** Evenbooks M7-3a: tax ID normalising and masking (never returns or logs a full ID). */

export type TaxIdType = 'ein' | 'ssn';

export const TAX_ID_TYPES: readonly TaxIdType[] = ['ein', 'ssn'];

/** 9 digits once dashes and surrounding spaces are removed, else null. */
export function normaliseTaxId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.trim().replace(/-/g, '');
  return /^\d{9}$/.test(digits) ? digits : null;
}

/** `***-**-1234` (SSN style) or `**-***1234` (EIN style). */
export function maskTaxId(
  type: TaxIdType | string | null | undefined,
  last4: string | null | undefined,
): string | null {
  if (!last4) return null;
  return type === 'ein' ? `**-***${last4}` : `***-**-${last4}`;
}

/** Formats a full 9-digit ID for a filing export. */
export function formatTaxId(
  type: TaxIdType | string | null | undefined,
  digits: string,
): string {
  return type === 'ein'
    ? `${digits.slice(0, 2)}-${digits.slice(2)}`
    : `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}
