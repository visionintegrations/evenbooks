import { describe, expect, it } from 'vitest';
import { canWith } from '@/lib/permissions';
import { canExport, EXPORT_LISTS, EXPORT_TRANSACTIONS, exportFileName, exportTarget } from './export-model';

describe('export model', () => {
  it('covers the four lists and ten transaction types, each with a unique resource', () => {
    expect(EXPORT_LISTS.map((t) => t.resource)).toEqual(['customers', 'vendors', 'items', 'accounts']);
    expect(EXPORT_TRANSACTIONS).toHaveLength(10);
    const all = [...EXPORT_LISTS, ...EXPORT_TRANSACTIONS].map((t) => t.resource);
    expect(new Set(all).size).toBe(all.length);
  });

  it('names the file after the list and today', () => {
    expect(exportFileName(exportTarget('items'), 'xlsx', new Date(2026, 11, 14))).toBe(
      'products-and-services-2026-12-14.xlsx',
    );
  });

  it('needs View on the list’s subject', () => {
    const can = canWith([{ subject: 'Customer', action: 'View' }]);
    expect(canExport(can, exportTarget('customers'))).toBe(true);
    expect(canExport(can, exportTarget('vendors'))).toBe(false);
    expect(canExport(canWith([{ subject: 'all', action: 'manage' }]), exportTarget('bills'))).toBe(true);
  });
});
