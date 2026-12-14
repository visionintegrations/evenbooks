import { describe, expect, it } from 'vitest';
import { can, canWith, UNREADABLE } from './permissions';

const ab = (...pairs: [string, string][]) => pairs.map(([subject, action]) => ({ subject, action }));

describe('can(subject, action)', () => {
  it('allows only the pairs the role has', () => {
    const list = ab(['TaxRate', 'View'], ['TaxRate', 'Create']);
    expect(can(list, 'TaxRate', 'Create')).toBe(true);
    expect(can(list, 'TaxRate', 'Edit')).toBe(false);
    expect(can(list, 'Cashflow', 'Create')).toBe(false);
  });

  it('treats "manage" as every action on a subject, and all/manage as everything', () => {
    expect(can(ab(['Cashflow', 'manage']), 'Cashflow', 'Delete')).toBe(true);
    expect(can(ab(['Cashflow', 'manage']), 'TaxRate', 'View')).toBe(false);
    expect(can(ab(['all', 'manage']), 'ManualJournal', 'Delete')).toBe(true);
  });

  it('hides actions while the role is loading', () => {
    expect(can(undefined, 'TaxRate', 'View')).toBe(false);
  });

  it('allows everything when the role could not be read (the engine still checks)', () => {
    expect(can(UNREADABLE, 'TaxRate', 'Delete')).toBe(true);
  });

  it('canWith binds a role to a reusable checker', () => {
    const check = canWith(ab(['Bill', 'Create']));
    expect(check('Bill', 'Create')).toBe(true);
    expect(check('Bill', 'Delete')).toBe(false);
  });
});
