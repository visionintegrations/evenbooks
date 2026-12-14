import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M8 P7 attachments (design/m8-p7-register-attachments.md): pure rules.
 *
 * Model refs are the engine's model class names, as `document_links.model_ref` stores them.
 */
export const TRANSACTION_REFS = [
  'SaleInvoice',
  'SaleEstimate',
  'SaleReceipt',
  'CreditNote',
  'PaymentReceived',
  'Bill',
  'BillPayment',
  'VendorCredit',
  'Expense',
  'ManualJournal',
] as const;
export const CONTACT_REFS = ['Customer', 'Vendor'] as const;
export const ATTACHABLE_REFS = [...TRANSACTION_REFS, ...CONTACT_REFS] as const;
export type AttachableRef = (typeof ATTACHABLE_REFS)[number];
export type ContactRef = (typeof CONTACT_REFS)[number];

export enum OB_ATTACHMENT_ERRORS {
  ATTACHMENT_NOT_FOUND = 'ATTACHMENT_NOT_FOUND',
  ATTACHMENT_MODEL_INVALID = 'ATTACHMENT_MODEL_INVALID',
  ATTACHMENT_RECORD_NOT_FOUND = 'ATTACHMENT_RECORD_NOT_FOUND',
  ATTACHMENT_ALREADY_LINKED = 'ATTACHMENT_ALREADY_LINKED',
}

const MESSAGES: Record<OB_ATTACHMENT_ERRORS, string> = {
  ATTACHMENT_NOT_FOUND: 'The file was not found.',
  ATTACHMENT_MODEL_INVALID: 'Files cannot be attached to this kind of record.',
  ATTACHMENT_RECORD_NOT_FOUND:
    'The record to attach the file to was not found.',
  ATTACHMENT_ALREADY_LINKED: 'The file is already attached to this record.',
};

const STATUS: Record<OB_ATTACHMENT_ERRORS, HttpStatus> = {
  ATTACHMENT_NOT_FOUND: HttpStatus.NOT_FOUND,
  ATTACHMENT_MODEL_INVALID: HttpStatus.BAD_REQUEST,
  ATTACHMENT_RECORD_NOT_FOUND: HttpStatus.NOT_FOUND,
  ATTACHMENT_ALREADY_LINKED: HttpStatus.CONFLICT,
};

export const attachmentError = (
  type: OB_ATTACHMENT_ERRORS,
  payload?: unknown,
) => new ServiceError(type, MESSAGES[type], payload, STATUS[type]);

export interface S3Settings {
  bucket?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
  endpoint?: string | null;
}

/**
 * Whether uploads can work: a bucket, plus static keys. With no custom endpoint (AWS itself) the SDK's role chain
 * may supply the keys, so a bucket is enough there. A custom endpoint (Garage, MinIO) without keys always fails.
 */
export function storageConfigured(s3: S3Settings | null | undefined): boolean {
  if (!s3?.bucket) return false;
  if (s3.accessKeyId && s3.secretAccessKey) return true;
  return !s3.endpoint;
}

export function isAttachableRef(ref: unknown): ref is AttachableRef {
  return (
    typeof ref === 'string' &&
    (ATTACHABLE_REFS as readonly string[]).includes(ref)
  );
}

export function assertAttachableRef(ref: unknown): AttachableRef {
  if (!isAttachableRef(ref))
    throw attachmentError(OB_ATTACHMENT_ERRORS.ATTACHMENT_MODEL_INVALID, {
      modelRef: ref,
    });
  return ref;
}

export function isContactRef(ref: string): ref is ContactRef {
  return (CONTACT_REFS as readonly string[]).includes(ref);
}

/** A contact row (`contacts.contact_service`) belongs under `Customer` or `Vendor` only. */
export function contactMatches(
  ref: ContactRef,
  contactService: string | null | undefined,
): boolean {
  return (contactService ?? '').toLowerCase() === ref.toLowerCase();
}

/** The field shown as the record's label in the Attachments list, per model ref. */
export const LABEL_FIELDS: Partial<Record<AttachableRef, string>> = {
  SaleInvoice: 'invoiceNo',
  SaleEstimate: 'estimateNumber',
  SaleReceipt: 'receiptNumber',
  CreditNote: 'creditNoteNumber',
  PaymentReceived: 'paymentReceiveNo',
  Bill: 'billNumber',
  BillPayment: 'paymentNumber',
  VendorCredit: 'vendorCreditNumber',
  Expense: 'referenceNo',
  ManualJournal: 'journalNumber',
  Customer: 'displayName',
  Vendor: 'displayName',
};

export function linkLabel(
  ref: AttachableRef,
  record: Record<string, unknown> | null | undefined,
): string {
  if (!record) return '';
  const field = LABEL_FIELDS[ref];
  const value = field ? record[field] : null;
  return value === null || value === undefined ? '' : String(value);
}

/** `attachment` disposition with an ASCII fallback name and the UTF-8 original (RFC 6266 / 5987). */
export function contentDisposition(name: string | null | undefined): string {
  const original = (name ?? '').trim() || 'attachment';
  const ascii = original.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(original).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export interface DocumentRow {
  id: number;
  key: string;
  originName?: string | null;
  size?: number | null;
  mimeType?: string | null;
  createdAt?: string | Date | null;
}

export interface LinkRow {
  documentId: number;
  modelRef: string;
  modelId: number;
}

export interface ListedAttachment {
  key: string;
  originName: string;
  size: number;
  mimeType: string;
  createdAt: string | null;
  links: { modelRef: string; modelId: number; label: string }[];
}

const isoOf = (v: string | Date | null | undefined): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
};

/** Documents (newest first) with their links; `labels` maps `<ref>:<id>` to the record's label. */
export function listAttachments(
  documents: DocumentRow[],
  links: LinkRow[],
  labels: Map<string, string>,
): ListedAttachment[] {
  const byDoc = new Map<number, LinkRow[]>();
  links.forEach((l) =>
    byDoc.set(l.documentId, [...(byDoc.get(l.documentId) ?? []), l]),
  );
  return [...documents]
    .sort((a, b) => b.id - a.id)
    .map((d) => ({
      key: d.key,
      originName: d.originName ?? '',
      size: Number(d.size ?? 0),
      mimeType: d.mimeType ?? '',
      createdAt: isoOf(d.createdAt),
      links: (byDoc.get(d.id) ?? [])
        .sort(
          (a, b) =>
            a.modelRef.localeCompare(b.modelRef) || a.modelId - b.modelId,
        )
        .map((l) => ({
          modelRef: l.modelRef,
          modelId: Number(l.modelId),
          label: labels.get(`${l.modelRef}:${l.modelId}`) ?? '',
        })),
    }));
}
