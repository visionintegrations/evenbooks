/**
 * Custom form styles (M8 P8, G18): the form types, the printable fields of each (the style keys the engine's paper
 * templates and the preview endpoint know), defaults, colour checks and permissions. Field names shown to the user
 * are our own wording; the default printed labels are the engine's.
 */
import type { FormStyleAttributes, FormStyleResource } from '@/data/form-styles';
import { settingsAccess, type Can } from '@/lib/permissions';

export const FORM_TYPES: { resource: FormStyleResource; label: string }[] = [
  { resource: 'SaleInvoice', label: 'Invoice' },
  { resource: 'SaleEstimate', label: 'Estimate' },
  { resource: 'SaleReceipt', label: 'Sales receipt' },
  { resource: 'CreditNote', label: 'Credit memo' },
  { resource: 'PaymentReceive', label: 'Payment receipt' },
];

export function formTypeLabel(resource: string): string {
  return FORM_TYPES.find((t) => t.resource === resource)?.label ?? resource;
}

export function isFormStyleResource(v: unknown): v is FormStyleResource {
  return FORM_TYPES.some((t) => t.resource === v);
}

/** One printable field: a show flag, a label, or both. */
export interface StyleField {
  name: string;
  show?: string;
  label?: string;
  defaultLabel?: string;
}
export interface FieldGroup {
  group: 'Header' | 'Table' | 'Footer';
  fields: StyleField[];
}

const f = (name: string, show?: string, label?: string, defaultLabel?: string): StyleField => ({
  name,
  ...(show ? { show } : {}),
  ...(label ? { label, defaultLabel } : {}),
});

const customerBlock = f('Customer address', 'showCustomerAddress', 'billedToLabel', 'Billed To');
const companyBlock = f('Company address', 'showCompanyAddress');
const tableFields = [
  f('Product or service column', undefined, 'lineItemLabel', 'Item'),
  f('Quantity column', undefined, 'lineQuantityLabel', 'Qty'),
  f('Rate column', undefined, 'lineRateLabel', 'Rate'),
  f('Amount column', undefined, 'lineTotalLabel', 'Total'),
];
const subtotal = f('Subtotal', 'showSubtotal', 'subtotalLabel', 'Subtotal');
const total = f('Total', 'showTotal', 'totalLabel', 'Total');
const note = f('Message to customer', 'showCustomerNote', 'customerNoteLabel', 'Customer Note');
const terms = f('Terms and conditions', 'showTermsConditions', 'termsConditionsLabel', 'Terms & Conditions');

const CATALOGUE: Record<FormStyleResource, FieldGroup[]> = {
  SaleInvoice: [
    {
      group: 'Header',
      fields: [
        companyBlock,
        customerBlock,
        f('Invoice number', 'showInvoiceNumber', 'invoiceNumberLabel', 'Invoice number'),
        f('Invoice date', 'showDateIssue', 'dateIssueLabel', 'Date of issue'),
        f('Due date', 'showDueDate', 'dueDateLabel', 'Date due'),
      ],
    },
    { group: 'Table', fields: tableFields },
    {
      group: 'Footer',
      fields: [
        subtotal,
        f('Discount', 'showDiscount', 'discountLabel', 'Discount'),
        f('Tax', 'showTaxes'),
        total,
        f('Payments received', 'showPaymentMade', 'paymentMadeLabel', 'Payment Made'),
        f('Balance due', 'showDueAmount', 'dueAmountLabel', 'Balance Due'),
        terms,
        f('Statement message', 'showStatement', 'statementLabel', 'Statement'),
      ],
    },
  ],
  SaleEstimate: [
    {
      group: 'Header',
      fields: [
        companyBlock,
        customerBlock,
        f('Estimate number', 'showEstimateNumber', 'estimateNumberLabel', 'Estimate Number'),
        f('Estimate date', 'showEstimateDate', 'estimateDateLabel', 'Estimate Date'),
        f('Expiration date', 'showExpirationDate', 'expirationDateLabel', 'Expiration Date'),
      ],
    },
    { group: 'Table', fields: tableFields },
    { group: 'Footer', fields: [subtotal, total, note, terms] },
  ],
  SaleReceipt: [
    {
      group: 'Header',
      fields: [
        companyBlock,
        customerBlock,
        f('Receipt number', 'showReceiptNumber', 'receiptNumberLabel', 'Receipt Number'),
        f('Receipt date', 'showReceiptDate', 'receiptDateLabel', 'Receipt Date'),
      ],
    },
    { group: 'Table', fields: tableFields },
    { group: 'Footer', fields: [subtotal, total, note, terms] },
  ],
  CreditNote: [
    {
      group: 'Header',
      fields: [
        companyBlock,
        customerBlock,
        f('Credit memo number', 'showCreditNoteNumber', 'creditNoteNumberLabel', 'Credit Note Number'),
        f('Credit memo date', 'showCreditNoteDate', 'creditNoteDateLabel', 'Credit Note Date'),
      ],
    },
    { group: 'Table', fields: tableFields },
    { group: 'Footer', fields: [subtotal, total, note, terms] },
  ],
  PaymentReceive: [
    {
      group: 'Header',
      fields: [
        companyBlock,
        customerBlock,
        f('Payment number', 'showPaymentReceivedNumber', 'paymentReceivedNumberLabel', 'Payment Number'),
        f('Payment date', 'showPaymentReceivedDate', 'paymentReceivedDateLabel', 'Payment Date'),
      ],
    },
    { group: 'Footer', fields: [subtotal, total] },
  ],
};

export function fieldGroups(resource: FormStyleResource): FieldGroup[] {
  return CATALOGUE[resource];
}

/** Defaults of a form type: every field shown, engine labels, company colours ('' = the company's), logo on. */
export function defaultAttributes(resource: FormStyleResource): FormStyleAttributes {
  const out: FormStyleAttributes = {
    primaryColor: '',
    secondaryColor: '',
    showCompanyLogo: true,
    companyLogoKey: '',
  };
  for (const g of CATALOGUE[resource])
    for (const field of g.fields) {
      if (field.show) out[field.show] = true;
      if (field.label) out[field.label] = field.defaultLabel ?? '';
    }
  return out;
}

/** The style's attributes over the form defaults; unknown keys are dropped. */
export function withDefaults(
  resource: FormStyleResource,
  saved: Record<string, unknown>,
): FormStyleAttributes {
  const out = defaultAttributes(resource);
  for (const [k, def] of Object.entries(out)) {
    const v = saved[k];
    if (typeof def === 'boolean' && typeof v === 'boolean') out[k] = v;
    else if (typeof def === 'string' && typeof v === 'string') out[k] = v;
  }
  return out;
}

/** A new style starts from the form type's default style, without its logo. */
export function startingAttributes(
  resource: FormStyleResource,
  fromDefault: Record<string, unknown>,
): FormStyleAttributes {
  return { ...withDefaults(resource, fromDefault), companyLogoKey: '' };
}

/** "#abc", "abc", "#aabbcc" → "#aabbcc"; anything else → null. */
export function normaliseHex(text: string): string | null {
  const t = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(t))
    return `#${t
      .split('')
      .map((c) => c + c)
      .join('')}`;
  return /^[0-9a-f]{6}$/.test(t) ? `#${t}` : null;
}

/** '' (company colour) or a hex colour is fine. */
export function hexProblem(text: string): string | null {
  if (text.trim() === '') return null;
  return normaliseHex(text) ? null : 'Enter a hex colour such as #2f6f4e.';
}

export const MAX_LABEL = 60;

export function styleProblems(s: { name: string; attributes: FormStyleAttributes }): Record<string, string> {
  const out: Record<string, string> = {};
  if (!s.name.trim()) out.name = 'Give the style a name.';
  else if (s.name.trim().length > 100) out.name = 'Keep the name to 100 characters.';
  for (const key of ['primaryColor', 'secondaryColor']) {
    const p = hexProblem(String(s.attributes[key] ?? ''));
    if (p) out[key] = p;
  }
  for (const [k, v] of Object.entries(s.attributes))
    if (k.endsWith('Label') && typeof v === 'string' && v.length > MAX_LABEL)
      out[k] = `Keep labels to ${MAX_LABEL} characters.`;
  return out;
}

/** Attributes that differ from the form defaults. */
export function attributeChanges(
  resource: FormStyleResource,
  attributes: FormStyleAttributes,
): Partial<FormStyleAttributes> {
  const defaults = defaultAttributes(resource);
  return Object.fromEntries(Object.entries(attributes).filter(([k, v]) => defaults[k] !== v));
}

/** Changing styles needs the accounting settings permission, as the engine's pdf-templates controller checks. */
export function styleAbilities(can: Can): { edit: boolean } {
  return { edit: settingsAccess(can).accounting };
}

/** Neutral preset swatches (not taken from any other product). */
export const SWATCHES = [
  '#1f2933',
  '#2f6f4e',
  '#1d4e89',
  '#7a3e9d',
  '#a23b2a',
  '#b7791f',
  '#3c6e71',
  '#5f6b7a',
];

/** Logo files the browser accepts before uploading. */
export function logoProblem(file: { type: string; size: number }): string | null {
  if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type))
    return 'Use a PNG, JPEG or SVG image.';
  if (file.size > 1024 * 1024) return 'The logo must be 1 MB or smaller.';
  if (file.size === 0) return 'That file is empty.';
  return null;
}
