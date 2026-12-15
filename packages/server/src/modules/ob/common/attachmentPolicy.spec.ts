import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import {
  ATTACHMENT_MULTER_LIMITS,
  MAX_ATTACHMENT_BYTES,
  attachmentContentDisposition,
  attachmentFileFilter,
  isAllowedAttachment,
  storedAttachmentContentType,
} from './attachmentPolicy';

const runFilter = (
  file: { originalname: string; mimetype: string },
  headers: Record<string, string> = {},
) =>
  new Promise<{ err: any; accept: boolean }>((resolve) =>
    attachmentFileFilter({ headers } as any, file as any, (err, accept) =>
      resolve({ err, accept }),
    ),
  );

describe('attachment size cap', () => {
  it('caps attachments at 20 MB', () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(20 * 1024 * 1024);
    expect(ATTACHMENT_MULTER_LIMITS.fileSize).toBe(MAX_ATTACHMENT_BYTES);
    expect(ATTACHMENT_MULTER_LIMITS.files).toBe(1);
  });

  it('refuses a request whose declared length is over the cap with 413', async () => {
    const { err, accept } = await runFilter(
      { originalname: 'big.pdf', mimetype: 'application/pdf' },
      { 'content-length': String(MAX_ATTACHMENT_BYTES + 2 * 1024 * 1024) },
    );
    expect(accept).toBe(false);
    expect(err).toBeInstanceOf(PayloadTooLargeException);
    expect(err.message).toMatch(/20 MB/);
  });

  it('lets a request just under the cap through', async () => {
    const { err, accept } = await runFilter(
      { originalname: 'ok.pdf', mimetype: 'application/pdf' },
      { 'content-length': String(MAX_ATTACHMENT_BYTES - 1024) },
    );
    expect(err).toBeNull();
    expect(accept).toBe(true);
  });
});

describe('attachment type allowlist', () => {
  it.each([
    ['receipt.pdf', 'application/pdf'],
    ['photo.PNG', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.jpeg', 'image/jpeg'],
    ['anim.gif', 'image/gif'],
    ['pic.webp', 'image/webp'],
    ['phone.heic', 'image/heic'],
    ['phone.heic', 'application/octet-stream'],
    ['rows.csv', 'text/csv'],
    ['rows.csv', 'application/vnd.ms-excel'],
    ['notes.txt', 'text/plain'],
    [
      'book.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['book.xls', 'application/vnd.ms-excel'],
    [
      'letter.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    ['letter.doc', 'application/msword'],
  ])('accepts %s (%s)', async (originalname, mimetype) => {
    expect(isAllowedAttachment(originalname, mimetype)).toBe(true);
    const { err, accept } = await runFilter({ originalname, mimetype });
    expect(err).toBeNull();
    expect(accept).toBe(true);
  });

  it.each([
    ['page.html', 'text/html'],
    ['image.svg', 'image/svg+xml'],
    ['run.exe', 'application/x-msdownload'],
    ['script.js', 'text/javascript'],
    ['noextension', 'application/pdf'],
    // Extension and declared type must agree.
    ['page.pdf', 'text/html'],
    ['receipt.html', 'application/pdf'],
    ['report.pdf.html', 'text/html'],
    // Extensions that match built-in object property names.
    ['file.constructor', 'application/pdf'],
    ['file.__proto__', 'application/pdf'],
  ])('refuses %s (%s) with 400', async (originalname, mimetype) => {
    expect(isAllowedAttachment(originalname, mimetype)).toBe(false);
    const { err, accept } = await runFilter({ originalname, mimetype });
    expect(accept).toBe(false);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      errorType: 'ATTACHMENT_TYPE_NOT_ALLOWED',
    });
  });
});

describe('attachmentContentDisposition', () => {
  it('serves a plain name as a download with both filename forms', () => {
    expect(attachmentContentDisposition('receipt.pdf')).toBe(
      `attachment; filename="receipt.pdf"; filename*=UTF-8''receipt.pdf`,
    );
  });

  it('keeps quotes, backslashes and line breaks out of the header', () => {
    const value = attachmentContentDisposition('a"b\\c\r\nX-Other: 1.pdf');
    expect(value).not.toMatch(/[\r\n]/);
    const ascii = /filename="([^"]*)"/.exec(value)![1];
    expect(ascii).not.toMatch(/["\\]/);
    expect(value).toContain(
      `filename*=UTF-8''a%22b%5Cc%0D%0AX-Other%3A%201.pdf`,
    );
  });

  it('encodes non-ASCII names per RFC 5987 with an ASCII fallback', () => {
    const value = attachmentContentDisposition('Rechnung März €.pdf');
    expect(value).toMatch(/^[\x20-\x7e]*$/);
    expect(value).toContain(`filename="Rechnung M_rz _.pdf"`);
    expect(value).toContain(
      `filename*=UTF-8''Rechnung%20M%C3%A4rz%20%E2%82%AC.pdf`,
    );
  });

  it("encodes the characters encodeURIComponent leaves alone ('()*)", () => {
    expect(attachmentContentDisposition("it's (1)*.txt")).toContain(
      `filename*=UTF-8''it%27s%20%281%29%2A.txt`,
    );
  });

  it('falls back to a default name when none is given', () => {
    expect(attachmentContentDisposition('')).toBe(
      `attachment; filename="attachment"; filename*=UTF-8''attachment`,
    );
    expect(attachmentContentDisposition(null, 'doc.bin')).toBe(
      `attachment; filename="doc.bin"; filename*=UTF-8''doc.bin`,
    );
  });
});

describe('storedAttachmentContentType', () => {
  it.each([
    ['receipt.pdf', 'application/pdf', 'application/pdf'],
    ['scan.JPG', 'image/pjpeg', 'image/pjpeg'],
    ['export.csv', 'application/octet-stream', 'text/csv'],
    ['export.csv', 'application/vnd.ms-excel', 'application/vnd.ms-excel'],
    ['photo.heic', 'application/octet-stream', 'image/heic'],
    ['notes.txt', 'text/plain; charset=utf-8', 'text/plain'],
  ])('stores %s (%s) as %s', (name, declared, stored) => {
    expect(storedAttachmentContentType(name, declared)).toBe(stored);
  });

  it('falls back to a generic type for a name off the list', () => {
    expect(storedAttachmentContentType('file.constructor', 'text/html')).toBe(
      'application/octet-stream',
    );
  });
});
