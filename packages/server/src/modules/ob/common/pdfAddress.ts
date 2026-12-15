/**
 * Evenbooks: address blocks for the sales document PDF templates and the customer portal.
 *
 * The PDF templates render the company and customer address blocks as HTML so the lines can
 * break. Every value is HTML-escaped first; only the template's own markup and the `<br />` line
 * breaks (added after escaping) remain as HTML. The portal gets the same lines as plain text.
 *
 * The company address is built from the organization's address settings only. Saved template
 * attributes never set it.
 */
import { findByIsoCountryCode } from '@bigcapital/utils';
import { escapeHtml } from './outputEscape';

/** Attributes the PDF templates take from the organization, never from a saved template. */
export const TENANT_OWNED_PDF_ATTRIBUTES = ['companyAddress'] as const;

type Replacements = Record<string, string | null | undefined>;

/** Fills each `{KEY}` in one pass (values are never re-scanned), then drops empty lines. */
const fillLines = (
  template: string,
  replacements: Replacements,
  encode: (value: string) => string,
): string =>
  template
    .replace(/\{([A-Z0-9_]+)\}/g, (_, key: string) =>
      encode(replacements[key] ?? ''),
    )
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n')
    .trim();

/** HTML address block: escaped values, line breaks as `<br />`. */
export const formatAddressHtml = (
  template: string,
  replacements: Replacements,
): string =>
  fillLines(template, replacements, escapeHtml).replace(/\n/g, '<br />');

/** Plain-text address: values as typed, lines joined with `\n`. */
export const formatAddressText = (
  template: string,
  replacements: Replacements,
): string =>
  fillLines(template, replacements, (value) => value)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

const ORGANIZATION_ADDRESS_LINES = `{ADDRESS_1}
{ADDRESS_2}
{CITY} {STATE} {POSTAL_CODE}
{COUNTRY}
{PHONE}`;

interface OrganizationAddressSource {
  name?: string | null;
  location?: string | null;
  address?: Record<string, any> | null;
}

/**
 * The organization address as plain-text lines (for the customer portal), or null. The name is
 * left out: the portal header shows it above the address.
 */
export const organizationAddressText = (
  meta?: OrganizationAddressSource | null,
): string | null => {
  if (!meta) return null;
  const address = meta.address ?? {};
  const text = formatAddressText(ORGANIZATION_ADDRESS_LINES, {
    ADDRESS_1: address.address1,
    ADDRESS_2: address.address2,
    CITY: address.city,
    STATE: address.stateProvince,
    POSTAL_CODE: address.postalCode,
    COUNTRY: meta.location
      ? (findByIsoCountryCode(meta.location)?.name ?? '')
      : '',
    PHONE: address.phone,
  });
  return text || null;
};

/** Returns a copy of the template attributes without the organization-owned ones. */
export const withoutTenantOwnedAttributes = <T extends Record<string, any>>(
  attributes?: T | null,
): Partial<T> => {
  const copy: Record<string, any> = { ...(attributes ?? {}) };
  for (const key of TENANT_OWNED_PDF_ATTRIBUTES) delete copy[key];
  return copy as Partial<T>;
};
