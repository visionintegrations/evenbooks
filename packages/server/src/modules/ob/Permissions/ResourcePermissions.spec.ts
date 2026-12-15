import { Ability } from '@casl/ability';
import { ForbiddenException } from '@nestjs/common';
import {
  assertResourceAbility,
  resourcePermissionSubject,
} from './ResourcePermissions';

describe('import/export resource permissions', () => {
  it.each([
    ['accounts', 'Account'],
    ['manual-journals', 'ManualJournal'],
    ['manual_journals', 'ManualJournal'],
    ['ManualJournal', 'ManualJournal'],
    ['sale_invoice', 'SaleInvoice'],
    ['SaleInvoice', 'SaleInvoice'],
    ['payment_received', 'PaymentReceive'],
    ['PaymentReceive', 'PaymentReceive'],
    ['bill_payment', 'PaymentMade'],
    ['bills', 'Bill'],
    ['tax-rate', 'TaxRate'],
    ['item_category', 'Item'],
    ['items', 'Item'],
    ['uncategorized_bank_transaction', 'Cashflow'],
    ['vendor_credit', 'VendorCredit'],
    ['expenses', 'Expense'],
  ])('maps %s to %s', (resource, subject) => {
    expect(resourcePermissionSubject(resource)).toBe(subject);
  });

  it('returns null for unknown or missing resources', () => {
    expect(resourcePermissionSubject('something_else')).toBeNull();
    expect(resourcePermissionSubject(undefined)).toBeNull();
    expect(resourcePermissionSubject('')).toBeNull();
  });

  const invoicesOnly = new Ability([
    { action: 'View', subject: 'SaleInvoice' },
    { action: 'Create', subject: 'SaleInvoice' },
  ]);
  const admin = new Ability([{ action: 'manage', subject: 'all' }]);

  it('allows the action on the mapped subject', () => {
    expect(() =>
      assertResourceAbility(invoicesOnly, 'View', 'sale_invoices'),
    ).not.toThrow();
    expect(() =>
      assertResourceAbility(invoicesOnly, 'Create', 'SaleInvoice'),
    ).not.toThrow();
  });

  it('refuses other subjects, unknown resources and a missing ability', () => {
    expect(() =>
      assertResourceAbility(invoicesOnly, 'View', 'manual_journals'),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertResourceAbility(invoicesOnly, 'Create', 'something_else'),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertResourceAbility(undefined, 'View', 'sale_invoices'),
    ).toThrow(ForbiddenException);
  });

  it('lets the administrator through for every resource', () => {
    expect(() =>
      assertResourceAbility(admin, 'Create', 'manual_journals'),
    ).not.toThrow();
    expect(() =>
      assertResourceAbility(admin, 'View', 'something_else'),
    ).not.toThrow();
  });
});
