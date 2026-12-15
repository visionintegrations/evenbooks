import { describe, expect, it } from 'vitest';
import type { PermissionSubject, TeamRole } from '@/data/members/types';
import {
  buildGrid,
  filterRows,
  fullAccess,
  isFullAccessRole,
  isReadOnlyRole,
  setFullAccess,
  toPayload,
  toggle,
  validateRole,
} from './role-grid';

const schema: PermissionSubject[] = [
  {
    subject: 'SaleInvoice',
    label: 'Invoices',
    abilities: [
      { key: 'View', label: 'View', default: true },
      { key: 'Create', label: 'Create', default: false },
    ],
  },
  {
    subject: 'Bill',
    label: 'Bills',
    abilities: [
      { key: 'View', label: 'View', default: false },
      { key: 'Delete', label: 'Delete', default: false },
    ],
  },
];

const stored: TeamRole = {
  id: 3,
  slug: 'bookkeeper',
  name: 'Bookkeeper',
  description: '',
  predefined: false,
  permissions: [
    { id: 30, subject: 'SaleInvoice', ability: 'Create', value: true },
    { id: 31, subject: 'SaleInvoice', ability: 'View', value: false },
  ],
};

describe('role grid', () => {
  it('a new role starts from the defaults', () => {
    expect(buildGrid(schema)).toEqual({
      SaleInvoice: { View: true, Create: false },
      Bill: { View: false, Delete: false },
    });
  });

  it('an existing role starts from what is stored; missing means not ticked', () => {
    expect(buildGrid(schema, stored)).toEqual({
      SaleInvoice: { View: false, Create: true },
      Bill: { View: false, Delete: false },
    });
  });

  it('Full access reflects and toggles a whole row', () => {
    let s = buildGrid(schema);
    expect(fullAccess(s, schema[0]!)).toBe('indeterminate');
    expect(fullAccess(s, schema[1]!)).toBe(false);
    s = setFullAccess(s, schema[1]!, true);
    expect(s.Bill).toEqual({ View: true, Delete: true });
    expect(fullAccess(s, schema[1]!)).toBe(true);
    s = toggle(s, 'Bill', 'Delete', false);
    expect(fullAccess(s, schema[1]!)).toBe('indeterminate');
  });

  it('the payload sends every checkbox and the stored permission ids', () => {
    const s = toggle(buildGrid(schema, stored), 'Bill', 'View', true);
    expect(toPayload(schema, s, stored.permissions)).toEqual([
      { subject: 'SaleInvoice', ability: 'View', value: false, permissionId: 31 },
      { subject: 'SaleInvoice', ability: 'Create', value: true, permissionId: 30 },
      { subject: 'Bill', ability: 'View', value: true },
      { subject: 'Bill', ability: 'Delete', value: false },
    ]);
  });

  it('a role with nothing ticked still sends items (the engine needs at least one)', () => {
    const none = setFullAccess(setFullAccess(buildGrid(schema), schema[0]!, false), schema[1]!, false);
    const payload = toPayload(schema, none);
    expect(payload).toHaveLength(4);
    expect(payload.every((p) => p.value === false)).toBe(true);
  });

  it('filters rows by subject or ability label', () => {
    expect(filterRows(schema, 'bill').map((r) => r.subject)).toEqual(['Bill']);
    expect(filterRows(schema, 'create').map((r) => r.subject)).toEqual(['SaleInvoice']);
    expect(filterRows(schema, '  ')).toBe(schema);
  });

  it('built-in roles are read-only; Admin has full access', () => {
    expect(isReadOnlyRole({ ...stored, predefined: true })).toBe(true);
    expect(isReadOnlyRole(stored)).toBe(false);
    expect(isFullAccessRole({ ...stored, slug: 'admin' })).toBe(true);
    expect(isFullAccessRole(stored)).toBe(false);
  });

  it('needs a role name', () => {
    expect(validateRole(' ')).toEqual({ name: 'Enter a role name.' });
    expect(validateRole('Bookkeeper')).toEqual({});
  });
});
