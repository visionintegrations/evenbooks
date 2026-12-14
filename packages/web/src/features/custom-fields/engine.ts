/**
 * M7.4a custom fields against the engine (`/api/ob/custom-fields`, `/api/ob/custom-field-values`). Bodies go out
 * in snake_case; `request()` camelises the answers.
 */
import { request } from '@/data/engine/http';
import type {
  CustomField,
  CustomFieldEntityType,
  CustomFieldInput,
  CustomFieldsSource,
  RecordField,
} from './types';

interface RawField {
  id: number;
  name: string;
  dataType: CustomField['dataType'];
  options?: string[] | null;
  active: boolean;
  typeLocked?: boolean;
  targets?: { entityType: CustomFieldEntityType; printOnForm?: boolean }[];
}

interface RawRecordField {
  fieldId: number;
  name: string;
  dataType: CustomField['dataType'];
  options?: string[] | null;
  readOnly?: boolean;
  value?: string | null;
}

export const mapField = (r: RawField): CustomField => ({
  id: Number(r.id),
  name: r.name,
  dataType: r.dataType,
  options: r.options ?? [],
  active: Boolean(r.active),
  typeLocked: Boolean(r.typeLocked),
  targets: (r.targets ?? []).map((t) => ({ entityType: t.entityType, printOnForm: Boolean(t.printOnForm) })),
});

export const mapRecordField = (r: RawRecordField): RecordField => ({
  fieldId: Number(r.fieldId),
  name: r.name,
  dataType: r.dataType,
  options: r.options ?? [],
  readOnly: Boolean(r.readOnly),
  value: r.value ?? null,
});

export const toBody = (input: Partial<CustomFieldInput>) => ({
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.dataType !== undefined ? { data_type: input.dataType } : {}),
  ...(input.options !== undefined ? { options: input.options } : {}),
  ...(input.targets !== undefined
    ? { targets: input.targets.map((t) => ({ entity_type: t.entityType, print_on_form: t.printOnForm })) }
    : {}),
});

export const customFieldsEngine: CustomFieldsSource = {
  async list() {
    return (await request<RawField[]>('GET', '/api/ob/custom-fields')).map(mapField);
  },
  async create(input) {
    return mapField(await request<RawField>('POST', '/api/ob/custom-fields', { body: toBody(input) }));
  },
  async edit(id, input) {
    return mapField(
      await request<RawField>('PUT', '/api/ob/custom-fields/{id}', { path: { id }, body: toBody(input) }),
    );
  },
  async setActive(id, active) {
    const url = active ? '/api/ob/custom-fields/{id}/reactivate' : '/api/ob/custom-fields/{id}/deactivate';
    return mapField(await request<RawField>('POST', url, { path: { id } }));
  },
  async getValues(entityType, entityId) {
    const res = await request<{ fields: RawRecordField[] }>(
      'GET',
      '/api/ob/custom-field-values/{entityType}/{entityId}',
      { path: { entityType, entityId } },
    );
    return res.fields.map(mapRecordField);
  },
  async putValues(entityType, entityId, values) {
    const res = await request<{ fields: RawRecordField[] }>(
      'PUT',
      '/api/ob/custom-field-values/{entityType}/{entityId}',
      {
        path: { entityType, entityId },
        body: { values: values.map((v) => ({ field_id: v.fieldId, value: v.value })) },
      },
    );
    return res.fields.map(mapRecordField);
  },
};
