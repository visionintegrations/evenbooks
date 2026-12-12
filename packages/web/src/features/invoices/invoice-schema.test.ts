import { describe, expect, it } from 'vitest';
import {
  defaultInvoice,
  invoiceSchema,
  lineCents,
  newLine,
  subtotalFor,
  totalsFor,
  type InvoiceLine,
} from './invoice-schema';

const line = (p: Partial<InvoiceLine>): InvoiceLine => ({ ...newLine(), ...p });

describe('invoice form logic', () => {
  it('starts with two blank lines, Net 30 and a due date 30 days out', () => {
    const v = defaultInvoice('1043', new Date(2026, 11, 12));
    expect(v.lines).toHaveLength(2);
    expect(v.terms).toBe('net_30');
    expect(v.invoiceDate).toBe('2026-12-12');
    expect(v.dueDate).toBe('2027-01-11');
  });

  it('computes line amounts from QuickMath qty and rate', () => {
    expect(lineCents(line({ qty: '4*2', rate: '65' }))).toBe(52_000);
    expect(lineCents(line({ qty: '1', rate: '1.005' }))).toBe(101);
    expect(lineCents(line({ amount: '12.50' }))).toBe(1_250);
  });

  it('subtotal rows sum the item rows since the previous subtotal', () => {
    const lines = [
      line({ qty: '1', rate: '10' }),
      line({ kind: 'subtotal' }),
      line({ qty: '2', rate: '5' }),
      line({ qty: '1', rate: '1' }),
      line({ kind: 'subtotal' }),
    ];
    expect(subtotalFor(lines, 1)).toBe(1_000);
    expect(subtotalFor(lines, 4)).toBe(1_100);
    expect(totalsFor({ lines, discountKind: 'percent', discountValue: '' }, 0).subtotal).toBe(2_100);
  });

  it('requires a customer and at least one line', () => {
    const r = invoiceSchema.safeParse(defaultInvoice('1043'));
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('customerId');
    expect(paths).toContain('lines');
  });

  it('rejects a due date before the invoice date', () => {
    const v = {
      ...defaultInvoice('1043'),
      customerId: 'c01',
      lines: [line({ description: 'x', amount: '1' })],
    };
    v.dueDate = '2000-01-01';
    const r = invoiceSchema.safeParse(v);
    expect(r.success).toBe(false);
  });
});
