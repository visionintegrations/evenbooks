import type {
  CustomField,
  CustomFieldDataType,
  CustomFieldEntityType,
  CustomFieldInput,
  CustomFieldTarget,
  RecordField,
} from './types';

export const MAX_ACTIVE_FIELDS = 30;
export const MAX_OPTIONS = 100;

export const DATA_TYPE_LABELS: Record<CustomFieldDataType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  dropdown: 'Dropdown list',
};

/** "Used for" check boxes, grouped as on the drawer. */
export const TARGET_GROUPS: {
  label: string;
  items: { type: CustomFieldEntityType; label: string; form: boolean }[];
}[] = [
  {
    label: 'Lists',
    items: [
      { type: 'Customer', label: 'Customers', form: false },
      { type: 'Vendor', label: 'Vendors', form: false },
      { type: 'Item', label: 'Products and services', form: false },
    ],
  },
  {
    label: 'Sales forms',
    items: [
      { type: 'SaleInvoice', label: 'Invoices', form: true },
      { type: 'SaleEstimate', label: 'Estimates', form: true },
      { type: 'SaleReceipt', label: 'Sales receipts', form: true },
      { type: 'CreditNote', label: 'Credit memos', form: true },
    ],
  },
  {
    label: 'Purchase forms',
    items: [
      { type: 'Bill', label: 'Bills', form: true },
      { type: 'Expense', label: 'Expenses and checks', form: true },
      { type: 'VendorCredit', label: 'Vendor credits', form: true },
    ],
  },
];

const LABEL_BY_TYPE = new Map(TARGET_GROUPS.flatMap((g) => g.items.map((i) => [i.type, i.label] as const)));

/** "Invoices, Bills" for the list's Used for column. */
export function usedForSummary(targets: CustomFieldTarget[]): string {
  if (!targets.length) return 'Not used yet';
  return targets.map((t) => LABEL_BY_TYPE.get(t.entityType) ?? t.entityType).join(', ');
}

export function printSummary(targets: CustomFieldTarget[]): string {
  const printed = targets.filter((t) => t.printOnForm);
  return printed.length
    ? printed.map((t) => LABEL_BY_TYPE.get(t.entityType) ?? t.entityType).join(', ')
    : '-';
}

/** Drawer state: options are edited as one line per choice. */
export interface FieldDraft {
  name: string;
  dataType: CustomFieldDataType;
  optionsText: string;
  targets: Partial<Record<CustomFieldEntityType, { on: boolean; print: boolean }>>;
}

export function emptyDraft(): FieldDraft {
  return { name: '', dataType: 'text', optionsText: '', targets: {} };
}

export function draftFromField(f: CustomField): FieldDraft {
  return {
    name: f.name,
    dataType: f.dataType,
    optionsText: f.options.join('\n'),
    targets: Object.fromEntries(f.targets.map((t) => [t.entityType, { on: true, print: t.printOnForm }])),
  };
}

export type DraftErrors = Partial<Record<'name' | 'options' | 'targets', string>>;

export function parseOptions(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Checks the drawer and builds the request body, or returns the problems to show. */
export function draftToInput(
  draft: FieldDraft,
  existing: CustomField[],
  editingId?: number,
): { input: CustomFieldInput } | { errors: DraftErrors } {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = 'Enter a name.';
  else if (name.length > 60) errors.name = 'Keep the name to 60 characters or fewer.';
  else if (
    existing.some((f) => f.active && f.id !== editingId && f.name.toLowerCase() === name.toLowerCase())
  )
    errors.name = 'Another active field already has this name.';
  const options = draft.dataType === 'dropdown' ? parseOptions(draft.optionsText) : [];
  if (draft.dataType === 'dropdown') {
    const unique = new Set(options.map((o) => o.toLowerCase()));
    if (!options.length) errors.options = 'Add at least one choice, one per line.';
    else if (options.length > MAX_OPTIONS) errors.options = `Use ${MAX_OPTIONS} choices or fewer.`;
    else if (unique.size !== options.length) errors.options = 'Each choice must be different.';
  }
  const targets: CustomFieldTarget[] = TARGET_GROUPS.flatMap((g) => g.items)
    .filter((i) => draft.targets[i.type]?.on)
    .map((i) => ({ entityType: i.type, printOnForm: i.form && Boolean(draft.targets[i.type]?.print) }));
  if (!targets.length) errors.targets = 'Pick at least one place to use this field.';
  if (Object.keys(errors).length) return { errors };
  return { input: { name, dataType: draft.dataType, options, targets } };
}

/** Client-side check of one value before saving; returns an error message or null. */
export function valueProblem(field: Pick<RecordField, 'dataType' | 'options'>, raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  switch (field.dataType) {
    case 'text':
      return v.length > 255 ? 'Keep this to 255 characters or fewer.' : null;
    case 'number':
      return /^-?\d{1,14}(\.\d{1,6})?$/.test(v) ? null : 'Enter a number, for example 12 or 12.5.';
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (!m) return 'Enter a date.';
      const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const d = new Date(Date.UTC(y, mo - 1, day));
      return d.getUTCMonth() === mo - 1 && d.getUTCDate() === day ? null : 'Enter a real date.';
    }
    case 'dropdown':
      return field.options.includes(v) ? null : 'Pick one of the choices.';
  }
}

/** The values that changed since load, as the PUT body (blank sends null, which clears). */
export function changedValues(
  fields: RecordField[],
  edits: Record<number, string>,
): { fieldId: number; value: string | null }[] {
  return fields
    .filter((f) => !f.readOnly && edits[f.fieldId] !== undefined)
    .map((f) => ({ fieldId: f.fieldId, value: (edits[f.fieldId] ?? '').trim() || null }))
    .filter((c) => c.value !== (fields.find((f) => f.fieldId === c.fieldId)?.value ?? null));
}

/** Read-only display: dates as the user's locale would show a plain date. */
export function formatValue(dataType: CustomFieldDataType, value: string | null): string {
  if (!value) return '';
  if (dataType === 'date') {
    const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString();
  }
  return value;
}

/** Fields shown on a record that has not been saved yet: every active field used for its type, empty. */
export function blankRecordFields(fields: CustomField[], type: CustomFieldEntityType): RecordField[] {
  return fields
    .filter((f) => f.active && f.targets.some((t) => t.entityType === type))
    .map((f) => ({
      fieldId: f.id,
      name: f.name,
      dataType: f.dataType,
      options: f.options,
      readOnly: false,
      value: null,
    }));
}
