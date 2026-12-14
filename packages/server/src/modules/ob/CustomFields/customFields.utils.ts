/**
 * Evenbooks M7.4a: pure rules for custom field definitions and values.
 * See docs/evenbooks/design/m7-custom-fields.md. Custom fields never post to
 * the general ledger; number values are informational, not money.
 */

export const CUSTOM_FIELD_DATA_TYPES = [
  'text',
  'number',
  'date',
  'dropdown',
] as const;
export type CustomFieldDataType = (typeof CUSTOM_FIELD_DATA_TYPES)[number];

/** Entity types a field can be used for; each name is also its CASL ability subject. */
export const CUSTOM_FIELD_ENTITY_TYPES = [
  'Customer',
  'Vendor',
  'Item',
  'SaleInvoice',
  'SaleEstimate',
  'SaleReceipt',
  'CreditNote',
  'Bill',
  'Expense',
  'VendorCredit',
] as const;
export type CustomFieldEntityType = (typeof CUSTOM_FIELD_ENTITY_TYPES)[number];

export const MAX_ACTIVE_CUSTOM_FIELDS = 30;
export const MAX_DROPDOWN_OPTIONS = 100;
export const MAX_NAME_LENGTH = 60;
export const MAX_TEXT_LENGTH = 255;

export const CUSTOM_FIELD_ERRORS = {
  CUSTOM_FIELD_NOT_FOUND: 'CUSTOM_FIELD_NOT_FOUND',
  CUSTOM_FIELD_NAME_REQUIRED: 'CUSTOM_FIELD_NAME_REQUIRED',
  CUSTOM_FIELD_NAME_TAKEN: 'CUSTOM_FIELD_NAME_TAKEN',
  CUSTOM_FIELD_TYPE_INVALID: 'CUSTOM_FIELD_TYPE_INVALID',
  CUSTOM_FIELD_OPTIONS_INVALID: 'CUSTOM_FIELD_OPTIONS_INVALID',
  CUSTOM_FIELD_TARGET_INVALID: 'CUSTOM_FIELD_TARGET_INVALID',
  CUSTOM_FIELD_LIMIT: 'CUSTOM_FIELD_LIMIT',
  CUSTOM_FIELD_TYPE_LOCKED: 'CUSTOM_FIELD_TYPE_LOCKED',
  CUSTOM_FIELD_VALUE_INVALID: 'CUSTOM_FIELD_VALUE_INVALID',
  CUSTOM_FIELD_NOT_APPLICABLE: 'CUSTOM_FIELD_NOT_APPLICABLE',
  CUSTOM_FIELD_ENTITY_NOT_FOUND: 'CUSTOM_FIELD_ENTITY_NOT_FOUND',
} as const;
export type CustomFieldError = keyof typeof CUSTOM_FIELD_ERRORS;

export const CUSTOM_FIELD_ERROR_MESSAGES: Record<CustomFieldError, string> = {
  CUSTOM_FIELD_NOT_FOUND: 'Custom field not found.',
  CUSTOM_FIELD_NAME_REQUIRED: `Give the field a name of up to ${MAX_NAME_LENGTH} characters.`,
  CUSTOM_FIELD_NAME_TAKEN: 'An active custom field already has this name.',
  CUSTOM_FIELD_TYPE_INVALID: 'Choose Text, Number, Date or Dropdown list.',
  CUSTOM_FIELD_OPTIONS_INVALID: `A dropdown list needs 1 to ${MAX_DROPDOWN_OPTIONS} different, non-empty choices.`,
  CUSTOM_FIELD_TARGET_INVALID:
    'Custom fields can be used only on the listed record and form types, once each.',
  CUSTOM_FIELD_LIMIT: `You can have at most ${MAX_ACTIVE_CUSTOM_FIELDS} active custom fields.`,
  CUSTOM_FIELD_TYPE_LOCKED:
    'The data type cannot change once a record has a value for this field.',
  CUSTOM_FIELD_VALUE_INVALID: 'The value does not match the field type.',
  CUSTOM_FIELD_NOT_APPLICABLE:
    'This field is inactive or not used on this kind of record.',
  CUSTOM_FIELD_ENTITY_NOT_FOUND: 'The record was not found.',
};

export interface CustomFieldTargetInput {
  entityType: string;
  printOnForm?: boolean;
}

export interface CustomFieldInput {
  name?: string;
  dataType?: string;
  options?: unknown[];
  targets?: CustomFieldTargetInput[];
}

export interface CustomFieldValue {
  name?: string;
  dataType?: CustomFieldDataType;
  options?: string[];
  targets?: { entityType: CustomFieldEntityType; printOnForm: boolean }[];
}

export type Result<T> = { value: T } | { error: CustomFieldError };

export const isEntityType = (v: unknown): v is CustomFieldEntityType =>
  typeof v === 'string' &&
  (CUSTOM_FIELD_ENTITY_TYPES as readonly string[]).includes(v);

export const isDataType = (v: unknown): v is CustomFieldDataType =>
  typeof v === 'string' &&
  (CUSTOM_FIELD_DATA_TYPES as readonly string[]).includes(v);

/** CASL subject guarding the values of an entity type (view to read, edit to write). */
export const abilitySubjectFor = (entityType: CustomFieldEntityType) =>
  entityType;

/** Validates a field definition. `partial` (edit) validates only the keys given. */
export const validateCustomFieldInput = (
  input: CustomFieldInput,
  partial = false,
  current?: { dataType: CustomFieldDataType; options: string[] },
): Result<CustomFieldValue> => {
  const out: CustomFieldValue = {};

  if (!partial || input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH) {
      return { error: 'CUSTOM_FIELD_NAME_REQUIRED' };
    }
    out.name = name;
  }

  if (!partial || input.dataType !== undefined) {
    if (!isDataType(input.dataType)) {
      return { error: 'CUSTOM_FIELD_TYPE_INVALID' };
    }
    out.dataType = input.dataType;
  }

  const dataType = out.dataType ?? current?.dataType;
  if (!partial || input.options !== undefined || input.dataType !== undefined) {
    if (dataType === 'dropdown') {
      const raw = input.options ?? (partial ? current?.options : undefined);
      if (!Array.isArray(raw)) return { error: 'CUSTOM_FIELD_OPTIONS_INVALID' };
      const options = raw.map((o) => (typeof o === 'string' ? o.trim() : ''));
      const lower = new Set(options.map((o) => o.toLowerCase()));
      if (
        options.length < 1 ||
        options.length > MAX_DROPDOWN_OPTIONS ||
        options.some((o) => !o || o.length > MAX_TEXT_LENGTH) ||
        lower.size !== options.length
      ) {
        return { error: 'CUSTOM_FIELD_OPTIONS_INVALID' };
      }
      out.options = options;
    } else {
      out.options = [];
    }
  }

  if (!partial || input.targets !== undefined) {
    const targets = input.targets ?? [];
    if (!Array.isArray(targets))
      return { error: 'CUSTOM_FIELD_TARGET_INVALID' };
    const seen = new Set<string>();
    const normalized: CustomFieldValue['targets'] = [];
    for (const t of targets) {
      if (!t || !isEntityType(t.entityType) || seen.has(t.entityType)) {
        return { error: 'CUSTOM_FIELD_TARGET_INVALID' };
      }
      seen.add(t.entityType);
      normalized.push({
        entityType: t.entityType,
        printOnForm: t.printOnForm === true,
      });
    }
    out.targets = normalized;
  }

  return { value: out };
};

export interface StoredValue {
  valueText: string | null;
  valueNumber: string | null;
  valueDate: string | null;
}

const NUMBER_RE = /^-?\d{1,14}(\.\d{1,6})?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isRealDate = (s: string) => {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
};

/**
 * Type-checks one value against its field. `{ value: null }` means "clear the
 * value" (null, undefined or blank input).
 */
export const normalizeFieldValue = (
  field: { dataType: CustomFieldDataType | string; options?: string[] | null },
  raw: unknown,
): Result<StoredValue | null> => {
  if (raw === null || raw === undefined) return { value: null };
  const invalid = { error: 'CUSTOM_FIELD_VALUE_INVALID' as const };
  if (typeof raw === 'number' && field.dataType === 'number') {
    if (!Number.isFinite(raw)) return invalid;
    raw = String(raw);
  }
  if (typeof raw !== 'string') return invalid;
  const s = raw.trim();
  if (!s) return { value: null };
  const empty: StoredValue = {
    valueText: null,
    valueNumber: null,
    valueDate: null,
  };

  switch (field.dataType) {
    case 'text':
      if (s.length > MAX_TEXT_LENGTH) return invalid;
      return { value: { ...empty, valueText: s } };
    case 'dropdown':
      if (!(field.options ?? []).includes(s)) return invalid;
      return { value: { ...empty, valueText: s } };
    case 'number':
      if (!NUMBER_RE.test(s)) return invalid;
      return { value: { ...empty, valueNumber: s } };
    case 'date':
      if (!isRealDate(s)) return invalid;
      return { value: { ...empty, valueDate: s } };
    default:
      return invalid;
  }
};

/** The value as shown to the client: a string (number as decimal string, date as yyyy-mm-dd) or null. */
export const presentValue = (
  dataType: CustomFieldDataType | string,
  row: {
    valueText?: string | null;
    valueNumber?: string | number | null;
    valueDate?: string | Date | null;
  },
): string | null => {
  if (dataType === 'number') {
    if (row.valueNumber === null || row.valueNumber === undefined) return null;
    const s = String(row.valueNumber);
    // DECIMAL(20,6) comes back padded ("12.500000"); trim trailing zeros.
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
  }
  if (dataType === 'date') {
    const d = row.valueDate;
    if (!d) return null;
    if (d instanceof Date) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return String(d).slice(0, 10);
  }
  return row.valueText ?? null;
};

export const checkActiveLimit = (
  activeCount: number,
): CustomFieldError | null =>
  activeCount >= MAX_ACTIVE_CUSTOM_FIELDS ? 'CUSTOM_FIELD_LIMIT' : null;

export const checkTypeLock = (
  currentType: string,
  nextType: string | undefined,
  valueCount: number,
): CustomFieldError | null =>
  nextType !== undefined && nextType !== currentType && valueCount > 0
    ? 'CUSTOM_FIELD_TYPE_LOCKED'
    : null;

export interface FieldLike {
  id: number;
  dataType: string;
  options?: string[] | null;
  active: boolean;
}

export interface ValueInput {
  fieldId: number;
  value?: unknown;
}

export type ValuePlan = {
  upserts: (StoredValue & { fieldId: number })[];
  deletes: number[];
};

/**
 * Decides the writes for a bulk value save on one record. A field must be active and used for the
 * record's type; blank values delete the stored value.
 */
export const planValueWrites = (
  fields: FieldLike[],
  targets: { fieldId: number; entityType: string }[],
  entityType: CustomFieldEntityType,
  values: ValueInput[],
): { value: ValuePlan } | { error: CustomFieldError; fieldId: number } => {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const applicable = new Set(
    targets.filter((t) => t.entityType === entityType).map((t) => t.fieldId),
  );
  const plan: ValuePlan = { upserts: [], deletes: [] };
  const seen = new Set<number>();
  for (const { fieldId, value } of values) {
    const field = byId.get(fieldId);
    if (!field || !field.active || !applicable.has(fieldId)) {
      return { error: 'CUSTOM_FIELD_NOT_APPLICABLE', fieldId };
    }
    if (seen.has(fieldId)) {
      return { error: 'CUSTOM_FIELD_VALUE_INVALID', fieldId };
    }
    seen.add(fieldId);
    const res = normalizeFieldValue(field, value);
    if ('error' in res) return { error: res.error, fieldId };
    if (res.value === null) plan.deletes.push(fieldId);
    else plan.upserts.push({ fieldId, ...res.value });
  }
  return { value: plan };
};

type AbilityLike = { can: (action: string, subject: string) => boolean };

/** Reading values needs the record type's View ability; writing needs Edit. */
export const canAccessValues = (
  ability: AbilityLike | undefined,
  entityType: CustomFieldEntityType,
  mode: 'read' | 'write',
) =>
  !!ability &&
  ability.can(mode === 'read' ? 'View' : 'Edit', abilitySubjectFor(entityType));
