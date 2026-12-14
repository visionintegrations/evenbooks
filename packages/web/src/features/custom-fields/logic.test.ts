import { describe, expect, it } from 'vitest';
import { mapField, mapRecordField, toBody } from './engine';
import {
  blankRecordFields,
  changedValues,
  draftFromField,
  draftToInput,
  emptyDraft,
  parseOptions,
  printSummary,
  usedForSummary,
  valueProblem,
} from './logic';
import type { CustomField, RecordField } from './types';

const field = (over: Partial<CustomField> = {}): CustomField => ({
  id: 1,
  name: 'PO number',
  dataType: 'text',
  options: [],
  active: true,
  typeLocked: false,
  targets: [{ entityType: 'SaleInvoice', printOnForm: true }],
  ...over,
});

describe('custom field drawer model', () => {
  it('builds the request from a valid draft, in the drawer order of targets', () => {
    const draft = {
      ...emptyDraft(),
      name: '  Crew no. ',
      targets: { Bill: { on: true, print: true }, Customer: { on: true, print: true } },
    };
    expect(draftToInput(draft, [])).toEqual({
      input: {
        name: 'Crew no.',
        dataType: 'text',
        options: [],
        targets: [
          { entityType: 'Customer', printOnForm: false },
          { entityType: 'Bill', printOnForm: true },
        ],
      },
    });
  });

  it('requires a name, a target and an unused active name', () => {
    const res = draftToInput(emptyDraft(), []);
    expect(res).toEqual({ errors: { name: 'Enter a name.', targets: expect.any(String) } });
    const dup = draftToInput(
      { ...emptyDraft(), name: 'po NUMBER', targets: { Bill: { on: true, print: false } } },
      [field()],
    );
    expect('errors' in dup && dup.errors.name).toMatch(/already/);
    const self = draftToInput(
      { ...emptyDraft(), name: 'PO number', targets: { Bill: { on: true, print: false } } },
      [field()],
      1,
    );
    expect('input' in self).toBe(true);
    const inactive = draftToInput(
      { ...emptyDraft(), name: 'PO number', targets: { Bill: { on: true, print: false } } },
      [field({ active: false })],
    );
    expect('input' in inactive).toBe(true);
  });

  it('dropdown choices: one per line, trimmed, unique, at least one', () => {
    expect(parseOptions(' North \n\nSouth\r\n')).toEqual(['North', 'South']);
    const base = {
      ...emptyDraft(),
      name: 'Rep',
      dataType: 'dropdown' as const,
      targets: { Bill: { on: true, print: false } },
    };
    expect(draftToInput({ ...base, optionsText: '' }, [])).toEqual({
      errors: { options: expect.any(String) },
    });
    expect(draftToInput({ ...base, optionsText: 'A\na' }, [])).toEqual({
      errors: { options: expect.any(String) },
    });
    const ok = draftToInput({ ...base, optionsText: 'A\nB' }, []);
    expect('input' in ok && ok.input.options).toEqual(['A', 'B']);
  });

  it('round-trips a saved field into the drawer', () => {
    const f = field({ dataType: 'dropdown', options: ['A', 'B'] });
    const d = draftFromField(f);
    expect(d.optionsText).toBe('A\nB');
    expect(draftToInput(d, [f], 1)).toEqual({
      input: { name: 'PO number', dataType: 'dropdown', options: ['A', 'B'], targets: f.targets },
    });
  });

  it('summarises Used for and Print on form', () => {
    const t = [
      { entityType: 'SaleInvoice' as const, printOnForm: true },
      { entityType: 'Item' as const, printOnForm: false },
    ];
    expect(usedForSummary(t)).toBe('Invoices, Products and services');
    expect(printSummary(t)).toBe('Invoices');
    expect(usedForSummary([])).toBe('Not used yet');
  });
});

describe('custom field values', () => {
  it('checks each type the way the engine does', () => {
    expect(valueProblem({ dataType: 'number', options: [] }, '12.5')).toBeNull();
    expect(valueProblem({ dataType: 'number', options: [] }, '1e3')).not.toBeNull();
    expect(valueProblem({ dataType: 'date', options: [] }, '2026-02-29')).not.toBeNull();
    expect(valueProblem({ dataType: 'date', options: [] }, '2028-02-29')).toBeNull();
    expect(valueProblem({ dataType: 'dropdown', options: ['A'] }, 'B')).not.toBeNull();
    expect(valueProblem({ dataType: 'text', options: [] }, 'x'.repeat(256))).not.toBeNull();
    expect(valueProblem({ dataType: 'number', options: [] }, '  ')).toBeNull();
  });

  const rf = (over: Partial<RecordField>): RecordField => ({
    fieldId: 1,
    name: 'A',
    dataType: 'text',
    options: [],
    readOnly: false,
    value: null,
    ...over,
  });

  it('sends only changed, editable values; blank clears', () => {
    const fields = [
      rf({ fieldId: 1, value: 'x' }),
      rf({ fieldId: 2, value: 'y' }),
      rf({ fieldId: 3, readOnly: true }),
    ];
    expect(changedValues(fields, { 1: ' x ', 2: '', 3: 'z' })).toEqual([{ fieldId: 2, value: null }]);
    expect(changedValues(fields, {})).toEqual([]);
  });

  it('a new record shows every active field used for its type', () => {
    const list = [field(), field({ id: 2, active: false }), field({ id: 3, targets: [] })];
    expect(blankRecordFields(list, 'SaleInvoice').map((f) => f.fieldId)).toEqual([1]);
    expect(blankRecordFields(list, 'Bill')).toEqual([]);
  });
});

describe('custom fields engine mapping', () => {
  it('maps the camelised answer and sends snake_case bodies', () => {
    expect(
      mapField({
        id: 4,
        name: 'N',
        dataType: 'date',
        options: null,
        active: true,
        typeLocked: true,
        targets: [{ entityType: 'Bill' }],
      }),
    ).toEqual({
      id: 4,
      name: 'N',
      dataType: 'date',
      options: [],
      active: true,
      typeLocked: true,
      targets: [{ entityType: 'Bill', printOnForm: false }],
    });
    expect(mapRecordField({ fieldId: 2, name: 'N', dataType: 'text', readOnly: true })).toMatchObject({
      readOnly: true,
      value: null,
    });
    expect(toBody({ name: 'N', targets: [{ entityType: 'Bill', printOnForm: true }] })).toEqual({
      name: 'N',
      targets: [{ entity_type: 'Bill', print_on_form: true }],
    });
  });
});
