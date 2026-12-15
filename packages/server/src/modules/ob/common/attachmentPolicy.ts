/**
 * Evenbooks: upload and download rules for file attachments (`POST/GET /api/attachments`).
 *
 * - Size: one file per request, at most `MAX_ATTACHMENT_BYTES` (20 MB, the same cap the web
 *   client applies). A request whose declared length is already over the cap is refused before
 *   anything is stored; multer's `fileSize` limit covers chunked or understated bodies.
 * - Types: common business documents only. The file name's extension and the declared type must
 *   both be on the list, and must belong to the same entry.
 * - Downloads: `Content-Disposition: attachment` with an ASCII-safe `filename` and an RFC 5987
 *   `filename*` carrying the original name, so quotes, line breaks and non-ASCII names cannot
 *   change the header.
 */
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { Request } from 'express';

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** Room for the multipart boundaries and part headers around the file itself. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export const ATTACHMENT_MULTER_LIMITS = {
  fileSize: MAX_ATTACHMENT_BYTES,
  files: 1,
} as const;

export const ATTACHMENT_SIZE_MESSAGE = 'Attachments can be at most 20 MB.';

const OCTET = 'application/octet-stream';

/** Allowed extensions and the declared types browsers send for each. */
export const ALLOWED_ATTACHMENT_TYPES: Record<string, readonly string[]> = {
  pdf: ['application/pdf', 'application/x-pdf'],
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/pjpeg'],
  jpeg: ['image/jpeg', 'image/pjpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  // Many browsers do not know HEIC/HEIF and send a generic type.
  heic: ['image/heic', 'image/heif', 'image/heic-sequence', OCTET],
  heif: ['image/heif', 'image/heic', 'image/heif-sequence', OCTET],
  // Windows often labels CSV files as Excel files.
  csv: [
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.ms-excel',
    OCTET,
  ],
  txt: ['text/plain'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    OCTET,
  ],
  xls: ['application/vnd.ms-excel', OCTET],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    OCTET,
  ],
  doc: ['application/msword', OCTET],
};

export const ATTACHMENT_TYPE_MESSAGE =
  'This file type cannot be attached. Attach a PDF, image (PNG, JPEG, GIF, WebP, HEIC), CSV, text, Excel or Word file.';

function extensionOf(filename: string): string {
  const name = String(filename ?? '');
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/** The allow-list entry for the file name's extension; own keys only. */
function allowedTypesFor(filename: string): readonly string[] | undefined {
  const ext = extensionOf(filename);
  return Object.prototype.hasOwnProperty.call(ALLOWED_ATTACHMENT_TYPES, ext)
    ? ALLOWED_ATTACHMENT_TYPES[ext]
    : undefined;
}

/**
 * The content type to store for an allowed file: the declared type when it names the
 * extension's own format, otherwise the extension's primary type (for example a CSV sent as
 * `application/octet-stream` is stored as `text/csv`).
 */
export function storedAttachmentContentType(
  filename: string,
  mimetype: string,
): string {
  const types = allowedTypesFor(filename);
  if (!types) return OCTET;
  const declared = normalizeType(mimetype);
  return declared !== OCTET && types.includes(declared) ? declared : types[0];
}

function normalizeType(mimetype: string): string {
  return String(mimetype ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function isAllowedAttachment(
  filename: string,
  mimetype: string,
): boolean {
  const types = allowedTypesFor(filename);
  if (!types) return false;
  return types.includes(normalizeType(mimetype));
}

type FileFilterCallback = (error: Error | null, acceptFile: boolean) => void;

/** multer `fileFilter`: runs before the file is stored. */
export function attachmentFileFilter(
  req: Pick<Request, 'headers'>,
  file: { originalname: string; mimetype: string },
  cb: FileFilterCallback,
): void {
  const declaredLength = Number(req.headers?.['content-length']);
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_ATTACHMENT_BYTES + MULTIPART_OVERHEAD_BYTES
  ) {
    return cb(new PayloadTooLargeException(ATTACHMENT_SIZE_MESSAGE), false);
  }
  if (!isAllowedAttachment(file.originalname, file.mimetype)) {
    return cb(
      new BadRequestException({
        errorType: 'ATTACHMENT_TYPE_NOT_ALLOWED',
        message: ATTACHMENT_TYPE_MESSAGE,
      }),
      false,
    );
  }
  cb(null, true);
}

/** RFC 5987 value-chars: encodeURIComponent plus the few characters it leaves alone. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function asciiFallback(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    out += code < 0x20 || code > 0x7e || ch === '"' || ch === '\\' ? '_' : ch;
  }
  return out;
}

/**
 * `attachment; filename="<ascii>"; filename*=UTF-8''<encoded>` for the given name.
 */
export function attachmentContentDisposition(
  filename: string | null | undefined,
  fallback = 'attachment',
): string {
  const name = String(filename ?? '').trim() || fallback;
  return `attachment; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeRfc5987(name)}`;
}

/** True when an S3 read failed because the object is not in storage. */
export function isMissingStorageObject(error: unknown): boolean {
  const err = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  if (!err) return false;
  return (
    err.name === 'NoSuchKey' ||
    err.name === 'NotFound' ||
    err.Code === 'NoSuchKey' ||
    err.$metadata?.httpStatusCode === 404
  );
}
