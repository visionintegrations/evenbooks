/** In-memory custom fields for "Explore with sample data" (invented names; nothing is sent anywhere). */
import type { CustomField, CustomFieldsSource, RecordField } from './types';

let nextId = 3;
const fields: CustomField[] = [
  {
    id: 1,
    name: 'Crew lead',
    dataType: 'text',
    options: [],
    active: true,
    typeLocked: false,
    targets: [
      { entityType: 'SaleInvoice', printOnForm: true },
      { entityType: 'SaleEstimate', printOnForm: false },
    ],
  },
  {
    id: 2,
    name: 'Region',
    dataType: 'dropdown',
    options: ['North', 'South', 'West'],
    active: true,
    typeLocked: false,
    targets: [{ entityType: 'Customer', printOnForm: false }],
  },
];
const values = new Map<string, string>();
const key = (type: string, id: string, fieldId: number) => `${type}:${id}:${fieldId}`;

const recordFields = (type: string, id: string): RecordField[] =>
  fields
    .filter(
      (f) => (f.active && f.targets.some((t) => t.entityType === type)) || values.has(key(type, id, f.id)),
    )
    .map((f) => ({
      fieldId: f.id,
      name: f.name,
      dataType: f.dataType,
      options: f.options,
      readOnly: !(f.active && f.targets.some((t) => t.entityType === type)),
      value: values.get(key(type, id, f.id)) ?? null,
    }));

const clone = (f: CustomField): CustomField => ({ ...f, options: [...f.options], targets: [...f.targets] });

export const customFieldsSample: CustomFieldsSource = {
  async list() {
    return fields.map(clone);
  },
  async create(input) {
    const f: CustomField = { id: nextId++, active: true, typeLocked: false, ...input };
    fields.push(f);
    return clone(f);
  },
  async edit(id, input) {
    const f = fields.find((x) => x.id === id);
    if (!f) throw new Error('Custom field not found.');
    Object.assign(f, input);
    return clone(f);
  },
  async setActive(id, active) {
    const f = fields.find((x) => x.id === id);
    if (!f) throw new Error('Custom field not found.');
    f.active = active;
    return clone(f);
  },
  async getValues(type, id) {
    return recordFields(type, id);
  },
  async putValues(type, id, vals) {
    for (const v of vals) {
      const k = key(type, id, v.fieldId);
      if (v.value === null) values.delete(k);
      else {
        values.set(k, v.value);
        const f = fields.find((x) => x.id === v.fieldId);
        if (f) f.typeLocked = true;
      }
    }
    return recordFields(type, id);
  },
};
