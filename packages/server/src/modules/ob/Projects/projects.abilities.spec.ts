import {
  assertTimesheetAbilities,
  canManageEmployees,
} from './projects.abilities';

const role = (...allowed: string[]) => ({
  can: (action: string, subject: string) =>
    subject === 'TimeActivity' && allowed.includes(action),
});
const plan = (inserts = 0, updates = 0, deletes = 0) => ({
  inserts: Array(inserts).fill({}),
  updates: Array(updates).fill({}),
  deletes: Array(deletes).fill(1),
});

describe('M7.2 timesheet abilities', () => {
  it('lets an Edit-only role change existing cells', () => {
    expect(() =>
      assertTimesheetAbilities(plan(0, 2, 0), role('Edit')),
    ).not.toThrow();
  });
  it('refuses inserts without Create', () => {
    expect(() => assertTimesheetAbilities(plan(1, 0, 0), role('Edit'))).toThrow(
      /Create TimeActivity/,
    );
  });
  it('refuses deletes without Delete', () => {
    expect(() => assertTimesheetAbilities(plan(0, 1, 1), role('Edit'))).toThrow(
      /Delete TimeActivity/,
    );
  });
  it('allows all with Create, Edit and Delete', () => {
    expect(() =>
      assertTimesheetAbilities(plan(1, 1, 1), role('Create', 'Edit', 'Delete')),
    ).not.toThrow();
  });
  it('refuses when there is no ability at all', () => {
    expect(() => assertTimesheetAbilities(plan(0, 1, 0), undefined)).toThrow();
  });
});

describe('M7.2 canManageEmployees', () => {
  it('is true with Employee manage-employees', () => {
    expect(
      canManageEmployees({
        can: (a: string, s: string) =>
          a === 'manage-employees' && s === 'Employee',
      }),
    ).toBe(true);
  });
  it('is true for admins (manage all)', () => {
    expect(
      canManageEmployees({
        can: (a: string, s: string) => a === 'manage' && s === 'all',
      }),
    ).toBe(true);
  });
  it('is false with only TimeActivity View, or no ability', () => {
    expect(canManageEmployees(role('View'))).toBe(false);
    expect(canManageEmployees(undefined)).toBe(false);
  });
});
