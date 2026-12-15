import {
  assertAttachableRef,
  contactMatches,
  linkLabel,
  listAttachments,
  storageConfigured,
} from './ObAttachments.rules';
import { attachmentContentDisposition as contentDisposition } from '../common/attachmentPolicy';

describe('ObAttachments rules (M8 P7)', () => {
  it('storageConfigured: a bucket plus keys, or a bucket on AWS itself', () => {
    expect(storageConfigured(null)).toBe(false);
    expect(storageConfigured({ bucket: '' })).toBe(false);
    expect(
      storageConfigured({ bucket: 'b', endpoint: 'http://garage:3900' }),
    ).toBe(false);
    expect(
      storageConfigured({
        bucket: 'b',
        endpoint: 'http://garage:3900',
        accessKeyId: 'k',
        secretAccessKey: 's',
      }),
    ).toBe(true);
    expect(storageConfigured({ bucket: 'b' })).toBe(true);
    expect(
      storageConfigured({ bucket: 'b', endpoint: 'x', accessKeyId: 'k' }),
    ).toBe(false);
  });

  it('accepts the engine model refs plus Customer and Vendor only', () => {
    expect(assertAttachableRef('Expense')).toBe('Expense');
    expect(assertAttachableRef('PaymentReceived')).toBe('PaymentReceived');
    expect(assertAttachableRef('Vendor')).toBe('Vendor');
    for (const bad of ['Item', 'expense', '', null, 3]) {
      expect(() => assertAttachableRef(bad)).toThrow(
        expect.objectContaining({ errorType: 'ATTACHMENT_MODEL_INVALID' }),
      );
    }
  });

  it('a contact must match the ref it is linked under', () => {
    expect(contactMatches('Customer', 'customer')).toBe(true);
    expect(contactMatches('Customer', 'vendor')).toBe(false);
    expect(contactMatches('Vendor', 'vendor')).toBe(true);
    expect(contactMatches('Vendor', null)).toBe(false);
  });

  it('labels a record by its number or name', () => {
    expect(linkLabel('SaleInvoice', { invoiceNo: 'INV-7' })).toBe('INV-7');
    expect(linkLabel('Bill', { billNumber: 'B-1' })).toBe('B-1');
    expect(linkLabel('Customer', { displayName: 'Ada' })).toBe('Ada');
    expect(linkLabel('Expense', { referenceNo: null })).toBe('');
    expect(linkLabel('Expense', undefined)).toBe('');
  });

  it('content disposition keeps the original name, with an ASCII fallback', () => {
    expect(contentDisposition('receipt one.pdf')).toBe(
      `attachment; filename="receipt one.pdf"; filename*=UTF-8''receipt%20one.pdf`,
    );
    expect(contentDisposition('Café "x".txt')).toBe(
      `attachment; filename="Caf_ _x_.txt"; filename*=UTF-8''Caf%C3%A9%20%22x%22.txt`,
    );
    expect(contentDisposition('')).toContain('filename="attachment"');
  });

  it('lists newest first with sorted, labelled links', () => {
    const out = listAttachments(
      [
        {
          id: 1,
          key: 'o/a',
          originName: 'a.pdf',
          size: 10,
          mimeType: 'application/pdf',
          createdAt: '2026-12-01 10:00:00',
        },
        {
          id: 2,
          key: 'o/b',
          originName: null,
          size: null,
          mimeType: null,
          createdAt: null,
        },
      ],
      [
        { documentId: 1, modelRef: 'Expense', modelId: 9 },
        { documentId: 1, modelRef: 'Customer', modelId: 3 },
      ],
      new Map([['Customer:3', 'Ada']]),
    );
    expect(out.map((a) => a.key)).toEqual(['o/b', 'o/a']);
    expect(out[0]).toEqual({
      key: 'o/b',
      originName: '',
      size: 0,
      mimeType: '',
      createdAt: null,
      links: [],
    });
    expect(out[1].links).toEqual([
      { modelRef: 'Customer', modelId: 3, label: 'Ada' },
      { modelRef: 'Expense', modelId: 9, label: '' },
    ]);
    expect(out[1].createdAt).toMatch(/^2026-12-01T/);
  });
});
