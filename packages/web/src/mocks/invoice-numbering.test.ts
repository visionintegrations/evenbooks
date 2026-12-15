import { afterEach, describe, expect, it } from 'vitest';
import type { InvoiceInput } from '@/data/types';
import { nextDocNumber } from '@/features/settings/settings-model';
import { mockSource, resetMockState } from './api';

const input = (invoiceNo: string): InvoiceInput => ({
  customerId: 'c01',
  invoiceDate: '2026-12-01',
  dueDate: '2026-12-31',
  invoiceNo,
  poNumber: '',
  message: '',
  discount: null,
  lines: [{ productId: '', description: 'Consulting', qty: 1, rate: 100, taxRateId: null }],
});

describe('sample invoice numbering (G39)', () => {
  afterEach(async () => {
    await mockSource.savePreferences({ invoicePrefix: '' });
    resetMockState();
  });

  it('moves the next number on when the prefilled number is saved', async () => {
    const first = nextDocNumber(await mockSource.preferences(), 'invoice');
    expect(first).toBe('1043');
    await mockSource.saveInvoice(null, input(first));
    expect(nextDocNumber(await mockSource.preferences(), 'invoice')).toBe('1044');
  });

  it('moves the next number on when Settings adds a prefix (save and new does not repeat it)', async () => {
    await mockSource.savePreferences({ invoicePrefix: 'INV-' });
    const first = nextDocNumber(await mockSource.preferences(), 'invoice');
    expect(first).toBe('INV-1043');
    await mockSource.saveInvoice(null, input(first));
    const second = nextDocNumber(await mockSource.preferences(), 'invoice');
    expect(second).toBe('INV-1044');
    await mockSource.saveInvoice(null, input(''));
    const saved = await mockSource.invoices();
    expect(saved.map((i) => i.invoiceNo)).toEqual(expect.arrayContaining(['INV-1043', 'INV-1044']));
    expect(nextDocNumber(await mockSource.preferences(), 'invoice')).toBe('INV-1045');
  });

  it('keeps the counter when the user types their own number', async () => {
    await mockSource.saveInvoice(null, input('CUSTOM-1'));
    expect(nextDocNumber(await mockSource.preferences(), 'invoice')).toBe('1043');
  });
});
