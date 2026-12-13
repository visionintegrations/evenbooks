import { describe, expect, it } from 'vitest';
import { customerSchema, emptyCustomer, formToCustomerInput, suggestDisplayName } from './customer-schema';

const base = { ...emptyCustomer('USD', '2026-12-12'), displayName: 'Maple Row Florists' };

describe('customer form', () => {
  it('requires a display name', () => {
    const r = customerSchema.safeParse(emptyCustomer());
    expect(r.success).toBe(false);
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toContain('displayName');
  });

  it('needs a parent for a sub-customer, a reason for tax exempt, and a non-negative credit limit', () => {
    const r = customerSchema.safeParse({
      ...base,
      isSubCustomer: true,
      taxExempt: true,
      creditLimit: '-5',
    });
    const paths = r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['parentId', 'taxExemptReason', 'creditLimit']));
  });

  it('refuses a customer as its own parent', () => {
    const r = customerSchema.safeParse({ ...base, id: '7', isSubCustomer: true, parentId: '7' });
    expect(r.success).toBe(false);
  });

  it('maps to input: cents, shipping same as billing, profile cleared when switched off', () => {
    const input = formToCustomerInput({
      ...base,
      billing: {
        line1: ' 4 Elm St ',
        line2: '',
        city: 'Fairview',
        state: 'TX',
        postcode: '75069',
        country: '',
      },
      sameAsBilling: true,
      creditLimit: '2,500.50',
      isSubCustomer: false,
      parentId: '9',
      billWithParent: true,
      taxExempt: false,
      taxExemptReason: 'resale',
      termId: '3',
    });
    expect(input.shipping).toEqual(input.billing);
    expect(input.billing.line1).toBe('4 Elm St');
    expect(input.profile).toEqual({
      termId: '3',
      parentId: null,
      billWithParent: false,
      taxExempt: false,
      taxExemptReason: null,
      taxExemptionDetails: null,
      creditLimit: 250_050,
    });
  });

  it('suggests a display name from the company, else first and last name', () => {
    expect(suggestDisplayName({ company: ' Dune Co ', firstName: 'A', lastName: 'B' })).toBe('Dune Co');
    expect(suggestDisplayName({ company: '', firstName: 'Rae', lastName: 'Lin' })).toBe('Rae Lin');
  });
});
