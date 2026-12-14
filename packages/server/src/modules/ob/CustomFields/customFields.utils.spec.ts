import {
  CUSTOM_FIELD_ENTITY_TYPES,
  MAX_ACTIVE_CUSTOM_FIELDS,
  abilitySubjectFor,
  isEntityType,
  normalizeFieldValue,
  validateCustomFieldInput,
} from './customFields.utils';

const field = (dataType: string, options: string[] = []) =>
  ({ id: 1, dataType, options }) as any;

describe('M7.4a custom fields: field definition validation', () => {
  it('accepts each data type with a trimmed name and targets', () => {
    for (const dataType of ['text', 'number', 'date']) {
      const res = validateCustomFieldInput({
        name: '  PO number ',
        dataType,
        targets: [{ entityType: 'SaleInvoice', printOnForm: true }],
      });
      expect(res).toEqual({
        value: {
          name: 'PO number',
          dataType,
          options: [],
          targets: [{ entityType: 'SaleInvoice', printOnForm: true }],
        },
      });
    }
  });

  it('requires a name of at most 60 characters', () => {
    expect(validateCustomFieldInput({ name: ' ', dataType: 'text' })).toEqual({
      error: 'CUSTOM_FIELD_NAME_REQUIRED',
    });
    expect(
      validateCustomFieldInput({ name: 'x'.repeat(61), dataType: 'text' }),
    ).toEqual({ error: 'CUSTOM_FIELD_NAME_REQUIRED' });
  });

  it('rejects an unknown data type', () => {
    expect(validateCustomFieldInput({ name: 'A', dataType: 'money' })).toEqual({
      error: 'CUSTOM_FIELD_TYPE_INVALID',
    });
  });

  it('requires dropdown options: 1 to 100 unique, non-empty values', () => {
    expect(
      validateCustomFieldInput({ name: 'Rep', dataType: 'dropdown' }),
    ).toEqual({ error: 'CUSTOM_FIELD_OPTIONS_INVALID' });
    expect(
      validateCustomFieldInput({
        name: 'Rep',
        dataType: 'dropdown',
        options: ['Ann', 'ann '],
      }),
    ).toEqual({ error: 'CUSTOM_FIELD_OPTIONS_INVALID' });
    expect(
      validateCustomFieldInput({
        name: 'Rep',
        dataType: 'dropdown',
        options: Array.from({ length: 101 }, (_, i) => `o${i}`),
      }),
    ).toEqual({ error: 'CUSTOM_FIELD_OPTIONS_INVALID' });
    const ok = validateCustomFieldInput({
      name: 'Rep',
      dataType: 'dropdown',
      options: [' Ann ', 'Bo'],
    });
    expect(ok).toEqual({
      value: expect.objectContaining({ options: ['Ann', 'Bo'] }),
    });
  });

  it('drops options for non-dropdown types', () => {
    const res = validateCustomFieldInput({
      name: 'A',
      dataType: 'text',
      options: ['x'],
    });
    expect(res).toEqual({ value: expect.objectContaining({ options: [] }) });
  });

  it('only allows targets from the allow-list, without duplicates', () => {
    expect(
      validateCustomFieldInput({
        name: 'A',
        dataType: 'text',
        targets: [{ entityType: 'ManualJournal' }],
      }),
    ).toEqual({ error: 'CUSTOM_FIELD_TARGET_INVALID' });
    expect(
      validateCustomFieldInput({
        name: 'A',
        dataType: 'text',
        targets: [{ entityType: 'Bill' }, { entityType: 'Bill' }],
      }),
    ).toEqual({ error: 'CUSTOM_FIELD_TARGET_INVALID' });
  });

  it('partial input keeps only the keys given', () => {
    expect(validateCustomFieldInput({ name: 'B' }, true)).toEqual({
      value: { name: 'B' },
    });
  });

  it('the allow-list covers the ten entity types, each mapped to an ability subject', () => {
    expect(CUSTOM_FIELD_ENTITY_TYPES).toHaveLength(10);
    expect(isEntityType('Bill')).toBe(true);
    expect(isEntityType('bill')).toBe(false);
    expect(abilitySubjectFor('Expense')).toBe('Expense');
    expect(MAX_ACTIVE_CUSTOM_FIELDS).toBe(30);
  });
});

describe('M7.4a custom fields: value validation per type', () => {
  it('text: trims, max 255, empty clears', () => {
    expect(normalizeFieldValue(field('text'), ' PO-1 ')).toEqual({
      value: { valueText: 'PO-1', valueNumber: null, valueDate: null },
    });
    expect(normalizeFieldValue(field('text'), '   ')).toEqual({ value: null });
    expect(normalizeFieldValue(field('text'), null)).toEqual({ value: null });
    expect(normalizeFieldValue(field('text'), 'x'.repeat(256))).toEqual({
      error: 'CUSTOM_FIELD_VALUE_INVALID',
    });
  });

  it('number: decimal string, up to 14 integer and 6 fraction digits, never a float', () => {
    expect(normalizeFieldValue(field('number'), '12.50')).toEqual({
      value: { valueText: null, valueNumber: '12.50', valueDate: null },
    });
    expect(normalizeFieldValue(field('number'), 7)).toEqual({
      value: { valueText: null, valueNumber: '7', valueDate: null },
    });
    expect(normalizeFieldValue(field('number'), '-0.000001')).toEqual({
      value: { valueText: null, valueNumber: '-0.000001', valueDate: null },
    });
    for (const bad of [
      '1e3',
      'abc',
      '1.1234567',
      '123456789012345',
      0.1 + 0.2,
    ]) {
      expect(normalizeFieldValue(field('number'), bad)).toEqual({
        error: 'CUSTOM_FIELD_VALUE_INVALID',
      });
    }
  });

  it('date: ISO yyyy-mm-dd and a real calendar date', () => {
    expect(normalizeFieldValue(field('date'), '2026-02-28')).toEqual({
      value: { valueText: null, valueNumber: null, valueDate: '2026-02-28' },
    });
    for (const bad of ['2026-02-30', '02/03/2026', '2026-2-3']) {
      expect(normalizeFieldValue(field('date'), bad)).toEqual({
        error: 'CUSTOM_FIELD_VALUE_INVALID',
      });
    }
  });

  it('dropdown: value must be one of the options', () => {
    const f = field('dropdown', ['North', 'South']);
    expect(normalizeFieldValue(f, 'South')).toEqual({
      value: { valueText: 'South', valueNumber: null, valueDate: null },
    });
    expect(normalizeFieldValue(f, 'East')).toEqual({
      error: 'CUSTOM_FIELD_VALUE_INVALID',
    });
  });

  it('rejects objects and booleans for every type', () => {
    for (const t of ['text', 'number', 'date']) {
      expect(normalizeFieldValue(field(t), { a: 1 } as any)).toEqual({
        error: 'CUSTOM_FIELD_VALUE_INVALID',
      });
      expect(normalizeFieldValue(field(t), true as any)).toEqual({
        error: 'CUSTOM_FIELD_VALUE_INVALID',
      });
    }
  });
});

describe('M7.4a custom fields: presenting stored values', () => {
  it('trims DECIMAL padding and formats dates', () => {
    const { presentValue } = jest.requireActual('./customFields.utils');
    expect(presentValue('number', { valueNumber: '12.500000' })).toBe('12.5');
    expect(presentValue('number', { valueNumber: '40.000000' })).toBe('40');
    expect(presentValue('number', { valueNumber: '100' })).toBe('100');
    expect(presentValue('date', { valueDate: new Date(2026, 0, 9) })).toBe(
      '2026-01-09',
    );
    expect(presentValue('date', { valueDate: '2026-01-09' })).toBe(
      '2026-01-09',
    );
    expect(presentValue('dropdown', { valueText: 'North' })).toBe('North');
  });
});

describe('M7.4a custom fields: limit, type lock, values plan, permissions', () => {
  const u = jest.requireActual('./customFields.utils');

  it('limit: a 31st active field is refused', () => {
    expect(u.checkActiveLimit(29)).toBeNull();
    expect(u.checkActiveLimit(30)).toBe('CUSTOM_FIELD_LIMIT');
  });

  it('type lock: the type cannot change once values exist', () => {
    expect(u.checkTypeLock('text', 'number', 0)).toBeNull();
    expect(u.checkTypeLock('text', 'text', 5)).toBeNull();
    expect(u.checkTypeLock('text', undefined, 5)).toBeNull();
    expect(u.checkTypeLock('text', 'number', 1)).toBe(
      'CUSTOM_FIELD_TYPE_LOCKED',
    );
  });

  const fields = [
    { id: 1, dataType: 'text', options: [], active: true },
    { id: 2, dataType: 'dropdown', options: ['A', 'B'], active: true },
    { id: 3, dataType: 'number', options: [], active: false },
    { id: 4, dataType: 'date', options: [], active: true },
  ];
  const targets = [
    { fieldId: 1, entityType: 'SaleInvoice' },
    { fieldId: 2, entityType: 'SaleInvoice' },
    { fieldId: 3, entityType: 'SaleInvoice' },
    { fieldId: 4, entityType: 'Bill' },
  ];

  it('values plan: upserts set values and deletes cleared ones', () => {
    const plan = u.planValueWrites(fields, targets, 'SaleInvoice', [
      { fieldId: 1, value: 'PO-9' },
      { fieldId: 2, value: '' },
    ]);
    expect(plan).toEqual({
      value: {
        upserts: [
          {
            fieldId: 1,
            valueText: 'PO-9',
            valueNumber: null,
            valueDate: null,
          },
        ],
        deletes: [2],
      },
    });
  });

  it('values plan: cross-entity, inactive and unknown fields are not applicable', () => {
    for (const fieldId of [3, 4, 99]) {
      expect(
        u.planValueWrites(fields, targets, 'SaleInvoice', [
          { fieldId, value: '1' },
        ]),
      ).toEqual({ error: 'CUSTOM_FIELD_NOT_APPLICABLE', fieldId });
    }
  });

  it('values plan: an invalid value names the field', () => {
    expect(
      u.planValueWrites(fields, targets, 'SaleInvoice', [
        { fieldId: 2, value: 'C' },
      ]),
    ).toEqual({ error: 'CUSTOM_FIELD_VALUE_INVALID', fieldId: 2 });
  });

  it('values plan: a field listed twice is invalid', () => {
    expect(
      u.planValueWrites(fields, targets, 'SaleInvoice', [
        { fieldId: 1, value: 'a' },
        { fieldId: 1, value: 'b' },
      ]),
    ).toEqual({ error: 'CUSTOM_FIELD_VALUE_INVALID', fieldId: 1 });
  });

  it('permissions: values use the record type view/edit abilities', () => {
    const ability = {
      can: (action: string, subject: string) =>
        subject === 'Bill' && action === 'View',
    };
    expect(u.canAccessValues(ability, 'Bill', 'read')).toBe(true);
    expect(u.canAccessValues(ability, 'Bill', 'write')).toBe(false);
    expect(u.canAccessValues(ability, 'Customer', 'read')).toBe(false);
    expect(u.canAccessValues(undefined, 'Bill', 'read')).toBe(false);
  });
});
