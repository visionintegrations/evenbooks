import { Ability } from '@casl/ability';
import { ForbiddenException } from '@nestjs/common';
import {
  assertSourceAbility,
  canRunSource,
  canViewSavedReport,
} from './builderPermissions';

const role = (rules: Array<[string, string]>) =>
  new Ability(rules.map(([action, subject]) => ({ action, subject })) as any);

describe('M7.4d builder permissions', () => {
  it('each source needs its own ability', () => {
    const ledger = role([['read-general-ledger', 'Report']]);
    const customers = role([['View', 'Customer']]);
    expect(canRunSource(ledger, 'transactions')).toBe(true);
    expect(canRunSource(ledger, 'customers')).toBe(false);
    expect(canRunSource(customers, 'customers')).toBe(true);
    expect(canRunSource(customers, 'vendors')).toBe(false);
    expect(canRunSource(role([['View', 'Item']]), 'items')).toBe(true);
    expect(() => assertSourceAbility(customers, 'transactions')).toThrow(
      ForbiddenException,
    );
    expect(canRunSource(role([['manage', 'all']]), 'vendors')).toBe(true);
  });

  it('private saved reports are visible to the creator and admins only', () => {
    const plain = role([['read-profit-loss', 'Report']]);
    const admin = role([['manage', 'all']]);
    const row = { shared: false, createdBy: 7 };
    expect(canViewSavedReport(row, 7, plain)).toBe(true);
    expect(canViewSavedReport(row, 8, plain)).toBe(false);
    expect(canViewSavedReport(row, 8, admin)).toBe(true);
    expect(canViewSavedReport({ shared: true, createdBy: 7 }, 8, plain)).toBe(
      true,
    );
    expect(canViewSavedReport({ shared: 0, createdBy: null }, 8, plain)).toBe(
      false,
    );
  });
});
