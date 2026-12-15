/**
 * Evenbooks: address blocks for the sales document PDF templates.
 *
 * The templates render the company and customer address blocks as HTML so the lines can break.
 * Every value is HTML-escaped first; only the template's own markup and the `<br />` line
 * breaks (added after escaping) remain as HTML.
 *
 * The company address is built from the organization's address settings only. Saved template
 * attributes never set it.
 */
import { escapeHtml } from './outputEscape';

/** Attributes the PDF templates take from the organization, never from a saved template. */
export const TENANT_OWNED_PDF_ATTRIBUTES = ['companyAddress'] as const;

/**
 * Replaces each `{KEY}` in the template with the escaped value, drops empty lines and turns line
 * breaks into `<br />`.
 */
export const formatAddressHtml = (
  template: string,
  replacements: Record<string, string | null | undefined>,
): string => {
  let html = Object.entries(replacements).reduce(
    (text, [key, value]) =>
      text.split(`{${key}}`).join(escapeHtml(value ?? '')),
    template,
  );
  // Placeholders without a value are left empty.
  html = html.replace(/\{[A-Z0-9_]+\}/g, '');
  html = html.replace(/\r\n?/g, '\n');
  html = html.replace(/^[ \t]*\n/gm, '');
  html = html.replace(/\n{2,}/g, '\n');
  html = html.trim();
  return html.replace(/\n/g, '<br />');
};

/** Returns a copy of the template attributes without the organization-owned ones. */
export const withoutTenantOwnedAttributes = <T extends Record<string, any>>(
  attributes?: T | null,
): Partial<T> => {
  const copy: Record<string, any> = { ...(attributes ?? {}) };
  for (const key of TENANT_OWNED_PDF_ATTRIBUTES) delete copy[key];
  return copy as Partial<T>;
};
