import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { normalizeEmail } from '@/modules/ob/ReportSchedules/recipients';

/** Evenbooks M8 P3: documents whose emails are recorded in `ob_sent_mails`. */
export const SENT_DOC_TYPES = [
  'invoice',
  'estimate',
  'receipt',
  'payment',
  'credit_note',
  'statement',
] as const;
export type SentDocType = (typeof SENT_DOC_TYPES)[number];

export enum SALES_MAIL_ERRORS {
  MAIL_NOT_CONFIGURED = 'MAIL_NOT_CONFIGURED',
  MAIL_RECIPIENT_REQUIRED = 'MAIL_RECIPIENT_REQUIRED',
  MAIL_RECIPIENT_INVALID = 'MAIL_RECIPIENT_INVALID',
  MAIL_SEND_FAILED = 'MAIL_SEND_FAILED',
}

const MESSAGES: Record<SALES_MAIL_ERRORS, string> = {
  MAIL_NOT_CONFIGURED:
    'Email is not set up on this server. Ask your administrator to configure SMTP.',
  MAIL_RECIPIENT_REQUIRED: 'Enter at least one email address in To.',
  MAIL_RECIPIENT_INVALID: 'One or more email addresses are not valid.',
  MAIL_SEND_FAILED: 'The email could not be sent. Try again later.',
};

const STATUS: Record<SALES_MAIL_ERRORS, HttpStatus> = {
  MAIL_NOT_CONFIGURED: HttpStatus.UNPROCESSABLE_ENTITY,
  MAIL_RECIPIENT_REQUIRED: HttpStatus.BAD_REQUEST,
  MAIL_RECIPIENT_INVALID: HttpStatus.BAD_REQUEST,
  MAIL_SEND_FAILED: HttpStatus.BAD_GATEWAY,
};

export const salesMailError = (type: SALES_MAIL_ERRORS, payload?: unknown) =>
  new ServiceError(type, MESSAGES[type], payload, STATUS[type]);

const MAX_PER_FIELD = 50;

/** Trimmed, lower-cased, de-duplicated addresses; throws MAIL_RECIPIENT_INVALID on a bad one. */
export function recipientList(list: readonly unknown[] | undefined): string[] {
  if (!list) return [];
  if (list.length > MAX_PER_FIELD)
    throw salesMailError(SALES_MAIL_ERRORS.MAIL_RECIPIENT_INVALID, {
      max: MAX_PER_FIELD,
    });
  const out: string[] = [];
  for (const raw of list) {
    const email = normalizeEmail(raw);
    if (!email)
      throw salesMailError(SALES_MAIL_ERRORS.MAIL_RECIPIENT_INVALID, {
        email: String(raw),
      });
    if (!out.includes(email)) out.push(email);
  }
  return out;
}

const ID_KEYS: Record<Exclude<SentDocType, 'statement'>, string> = {
  invoice: 'saleInvoiceId',
  estimate: 'saleEstimateId',
  receipt: 'saleReceiptId',
  payment: 'paymentReceiveId',
  credit_note: 'creditNoteId',
};

/** The document id carried by the engine's `on*MailSent` event payload, or null. */
export function sentDocId(
  type: Exclude<SentDocType, 'statement'>,
  payload: Record<string, unknown> | null | undefined,
): number | null {
  const id = Number(payload?.[ID_KEYS[type]]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** "1,2,3" (or an array) → unique positive ints, at most 500. */
export function parseDocIds(raw: unknown): number[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(',');
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(String(p).trim());
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
    if (out.length === 500) break;
  }
  return out;
}

export interface SentRowLike {
  docId: number;
  sentTo: string;
  sentAt: string | Date;
}

/** Latest send per document (rows in any order), with how many times it was sent. */
export function latestByDoc<T extends SentRowLike>(
  rows: readonly T[],
): (T & { count: number })[] {
  const by = new Map<number, T & { count: number }>();
  for (const r of rows) {
    const cur = by.get(r.docId);
    if (!cur) by.set(r.docId, { ...r, count: 1 });
    else {
      const later =
        new Date(r.sentAt).getTime() > new Date(cur.sentAt).getTime();
      by.set(r.docId, { ...(later ? r : cur), count: cur.count + 1 });
    }
  }
  return [...by.values()].sort((a, b) => a.docId - b.docId);
}
