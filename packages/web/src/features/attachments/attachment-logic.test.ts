import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { AttachmentFile } from '@/data/attachment-wire';
import {
  ATTACHMENT_ACCEPT,
  attachmentKeys,
  filterAttachments,
  formatSize,
  linkHref,
  linkText,
  MAX_ATTACHMENT_BYTES,
  uploadErrorMessage,
  uploadProblem,
} from './attachment-logic';

const file = (key: string, name: string, links: AttachmentFile['links'] = []): AttachmentFile => ({
  key,
  name,
  size: 10,
  mimeType: 'application/pdf',
  uploadedAt: null,
  links,
});

describe('attachment logic (M8 P7)', () => {
  it('formats sizes in KB and MB', () => {
    expect(formatSize(0)).toBe('0 KB');
    expect(formatSize(100)).toBe('1 KB');
    expect(formatSize(5_000)).toBe('5 KB');
    expect(formatSize(3.5 * 1024 * 1024)).toBe('3.5 MB');
  });

  it('refuses empty and too-large files', () => {
    expect(uploadProblem({ name: 'a.pdf', size: 10 })).toBeNull();
    expect(uploadProblem({ name: 'a.pdf', size: 0 })).toBe('a.pdf is empty.');
    expect(uploadProblem({ name: 'b.pdf', size: MAX_ATTACHMENT_BYTES + 1 })).toBe(
      'b.pdf is larger than 20 MB.',
    );
    expect(uploadProblem({ name: 'c.pdf', size: MAX_ATTACHMENT_BYTES })).toBeNull();
  });

  it('accepts the file types the server allows, and refuses others', () => {
    expect(ATTACHMENT_ACCEPT).toBe(
      '.pdf,.png,.jpg,.jpeg,.gif,.webp,.heic,.heif,.csv,.txt,.xlsx,.xls,.docx,.doc',
    );
    for (const name of [
      'a.PDF',
      'scan.jpeg',
      'photo.heic',
      'export.csv',
      'notes.txt',
      'book.xlsx',
      'memo.doc',
    ]) {
      expect(uploadProblem({ name, size: 10 })).toBeNull();
    }
    for (const name of ['page.html', 'image.svg', 'archive.zip', 'noextension', 'file.constructor']) {
      expect(uploadProblem({ name, size: 10 })).toBe(
        `${name} cannot be attached. Attach a PDF, image, CSV, text, Excel or Word file.`,
      );
    }
  });

  it('names and opens the record a file is attached to', () => {
    expect(linkText({ modelRef: 'SaleInvoice', modelId: '3', label: '1001' })).toBe('Invoice 1001');
    expect(linkText({ modelRef: 'Expense', modelId: '4', label: '' })).toBe('Expense');
    expect(linkText({ modelRef: 'Customer', modelId: '5', label: 'Smith Wedding' })).toBe(
      'Customer Smith Wedding',
    );
    expect(linkHref({ modelRef: 'Expense', modelId: '4' })).toBe('/expenses/4');
    expect(linkHref({ modelRef: 'Bill', modelId: '2' })).toBe('/bills/2');
    expect(linkHref({ modelRef: 'SaleInvoice', modelId: '3' })).toBe('/invoices/3');
    expect(linkHref({ modelRef: 'Customer', modelId: '5' })).toBe('/customers/5');
    expect(linkHref({ modelRef: 'Vendor', modelId: '6' })).toBe('/vendors/6');
    expect(linkHref({ modelRef: 'PaymentReceived', modelId: '7' })).toBe('/payments/7');
    expect(linkHref({ modelRef: 'BillPayment', modelId: '8' })).toBe('/bill-payments/8');
    expect(linkHref({ modelRef: 'VendorCredit', modelId: '9' })).toBeNull();
  });

  it('filters the Attachments page by text and attached state', () => {
    const files = [
      file('k1', 'receipt.pdf', [{ modelRef: 'Expense', modelId: '1', label: 'EXP-1' }]),
      file('k2', 'contract.pdf'),
    ];
    expect(filterAttachments(files, { show: 'linked' }).map((f) => f.key)).toEqual(['k1']);
    expect(filterAttachments(files, { show: 'unlinked' }).map((f) => f.key)).toEqual(['k2']);
    expect(filterAttachments(files, { search: 'exp-1' }).map((f) => f.key)).toEqual(['k1']);
    expect(filterAttachments(files, { search: 'CONTRACT' }).map((f) => f.key)).toEqual(['k2']);
    expect(filterAttachments(files, {}).length).toBe(2);
  });

  it('sends each key once, in order', () => {
    expect(attachmentKeys([file('a', 'a'), file('b', 'b'), file('a', 'a')])).toEqual(['a', 'b']);
  });

  it('explains a storage failure', () => {
    expect(uploadErrorMessage(new ApiError('Internal server error', 500), 'a.pdf')).toMatch(
      /storage may not be set up/,
    );
    expect(uploadErrorMessage(new ApiError('Too big', 413), 'a.pdf')).toBe('a.pdf: Too big');
  });
});
