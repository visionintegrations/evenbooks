import { describe, expect, it } from 'vitest';
import {
  FORM_TYPES,
  attributeChanges,
  fieldGroups,
  formTypeLabel,
  hexProblem,
  normaliseHex,
  startingAttributes,
  styleAbilities,
  styleProblems,
  withDefaults,
} from './form-style-logic';

describe('form style logic (M8 P8, G18)', () => {
  it('lists the five form types in QuickBooks order with our labels', () => {
    expect(FORM_TYPES.map((t) => t.resource)).toEqual([
      'SaleInvoice',
      'SaleEstimate',
      'SaleReceipt',
      'CreditNote',
      'PaymentReceive',
    ]);
    expect(formTypeLabel('CreditNote')).toBe('Credit memo');
    expect(formTypeLabel('Nope')).toBe('Nope');
  });

  it('has a field catalogue per form type, grouped header / table / footer', () => {
    const inv = fieldGroups('SaleInvoice');
    expect(inv.map((g) => g.group)).toEqual(['Header', 'Table', 'Footer']);
    const keys = inv.flatMap((g) => g.fields.map((f) => f.show ?? f.label));
    expect(keys).toContain('showDueDate');
    expect(keys).toContain('showPaymentMade');
    const due = inv[0]!.fields.find((f) => f.show === 'showDueDate')!;
    expect(due.label).toBe('dueDateLabel');
    expect(due.defaultLabel).toBe('Date due');
    // Payment receipts have no table lines.
    expect(fieldGroups('PaymentReceive').map((g) => g.group)).toEqual(['Header', 'Footer']);
    // Every catalogue key is one the engine's paper template knows for that form.
    expect(fieldGroups('SaleEstimate').flatMap((g) => g.fields.map((f) => f.show))).toContain(
      'showExpirationDate',
    );
  });

  it('fills missing attributes from the form defaults', () => {
    const a = withDefaults('SaleInvoice', { showDueDate: false, dueDateLabel: 'Pay by' });
    expect(a.showDueDate).toBe(false);
    expect(a.dueDateLabel).toBe('Pay by');
    expect(a.showInvoiceNumber).toBe(true);
    expect(a.invoiceNumberLabel).toBe('Invoice number');
    expect(a.showCompanyLogo).toBe(true);
    expect(a.primaryColor).toBe(''); // '' = the company colour
  });

  it('starts a new style from the default style of the form type, without its logo', () => {
    expect(
      startingAttributes('SaleInvoice', {
        primaryColor: '#335577',
        companyLogoKey: 'k/logo.png',
        showTaxes: false,
      }),
    ).toMatchObject({ primaryColor: '#335577', showTaxes: false, companyLogoKey: '' });
  });

  it('validates and normalises hex colours', () => {
    expect(normaliseHex(' #AbC ')).toBe('#aabbcc');
    expect(normaliseHex('#123456')).toBe('#123456');
    expect(normaliseHex('123456')).toBe('#123456');
    expect(normaliseHex('red')).toBeNull();
    expect(hexProblem('#12345')).toMatch(/hex/i);
    expect(hexProblem('#123')).toBeNull();
    expect(hexProblem('')).toBeNull();
  });

  it('checks the name, colours and labels before saving', () => {
    const attrs = withDefaults('SaleInvoice', {});
    expect(styleProblems({ name: '', attributes: attrs })).toMatchObject({ name: expect.any(String) });
    expect(
      styleProblems({
        name: 'Mine',
        attributes: { ...attrs, primaryColor: 'blue', dueDateLabel: 'x'.repeat(61) },
      }),
    ).toMatchObject({ primaryColor: expect.any(String), dueDateLabel: expect.any(String) });
    expect(styleProblems({ name: 'Mine', attributes: attrs })).toEqual({});
  });

  it('reports only the attributes that changed from the form defaults', () => {
    expect(attributeChanges('SaleInvoice', withDefaults('SaleInvoice', { showDueDate: false }))).toEqual({
      showDueDate: false,
    });
  });

  it('maps permissions: Preferences / Mutate edits, everyone else reads', () => {
    expect(styleAbilities(() => true)).toEqual({ edit: true });
    expect(styleAbilities(() => false)).toEqual({ edit: false });
  });
});
