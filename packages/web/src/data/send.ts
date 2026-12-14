/**
 * M8 P3 send and print (design/m8-p3-send-print.md): sales-form PDFs, the engine's email defaults and send
 * endpoints, the SMTP status and the "sent" log (Evenbooks `ob/SalesMail`), and statement email.
 *
 * These need the engine. Sample sessions simulate sending in the screens and never call these.
 */
import { queryOptions } from '@tanstack/react-query';
import { request, requestBlob, type EnginePath } from './engine/http';
import { statementQuery } from './engine/sales-docs';
import type { StatementParams } from './sales-docs';

export type SendDocKind = 'invoice' | 'estimate' | 'receipt' | 'payment' | 'creditNote';

interface KindPaths {
  doc: EnginePath;
  mail: EnginePath;
  /** Body flag the engine reads to attach the PDF. */
  attachKey: string;
  /** `ob_sent_mails.doc_type`. */
  docType: string;
  label: string;
}

export const SEND_KINDS: Record<SendDocKind, KindPaths> = {
  invoice: {
    doc: '/api/sale-invoices/{id}',
    mail: '/api/sale-invoices/{id}/mail',
    attachKey: 'attachInvoice',
    docType: 'invoice',
    label: 'Invoice',
  },
  estimate: {
    doc: '/api/sale-estimates/{id}',
    mail: '/api/sale-estimates/{id}/mail',
    attachKey: 'attachEstimate',
    docType: 'estimate',
    label: 'Estimate',
  },
  receipt: {
    doc: '/api/sale-receipts/{id}',
    mail: '/api/sale-receipts/{id}/mail',
    attachKey: 'attachReceipt',
    docType: 'receipt',
    label: 'Sales receipt',
  },
  payment: {
    doc: '/api/payments-received/{id}',
    mail: '/api/payments-received/{id}/mail',
    attachKey: 'attachPdf',
    docType: 'payment',
    label: 'Payment',
  },
  creditNote: {
    doc: '/api/credit-notes/{id}',
    mail: '/api/credit-notes/{id}/mail',
    attachKey: 'attachPdf',
    docType: 'credit_note',
    label: 'Credit memo',
  },
};

/** What the email dialog edits. */
export interface MailDraft {
  to: string[];
  cc: string[];
  subject: string;
  message: string;
  attachPdf: boolean;
}

export interface SentMail {
  docId: string;
  sentTo: string;
  sentAt: string;
  count: number;
}

interface RawMailState {
  to?: string[] | string | null;
  cc?: string[] | string | null;
  subject?: string | null;
  message?: string | null;
  attachInvoice?: boolean;
  attachEstimate?: boolean;
  attachReceipt?: boolean;
  attachPdf?: boolean;
}

const asList = (v: string[] | string | null | undefined): string[] =>
  Array.isArray(v) ? v.filter(Boolean) : v ? [v] : [];

/** Engine mail state (GET :id/mail) → dialog draft. */
export function draftFromState(kind: SendDocKind, raw: RawMailState): MailDraft {
  const attach = (raw as Record<string, unknown>)[SEND_KINDS[kind].attachKey];
  return {
    to: asList(raw.to),
    cc: asList(raw.cc),
    subject: raw.subject ?? '',
    message: raw.message ?? '',
    attachPdf: attach === undefined ? true : !!attach,
  };
}

/** Dialog draft → POST :id/mail body. */
export function mailBody(kind: SendDocKind, d: MailDraft): Record<string, unknown> {
  return {
    to: d.to,
    ...(d.cc.length ? { cc: d.cc } : {}),
    subject: d.subject,
    message: d.message,
    [SEND_KINDS[kind].attachKey]: d.attachPdf,
  };
}

export const sendApi = {
  /** The form's PDF, rendered by the engine (Gotenberg). */
  pdf: (kind: SendDocKind, id: string) =>
    requestBlob(SEND_KINDS[kind].doc, { path: { id }, headers: { accept: 'application/pdf' } }),

  mailDraft: async (kind: SendDocKind, id: string) =>
    draftFromState(kind, await request<RawMailState>('GET', SEND_KINDS[kind].mail, { path: { id } })),

  /** Queues the email in the engine (it goes out a moment later). */
  send: (kind: SendDocKind, id: string, draft: MailDraft) =>
    request<unknown>('POST', SEND_KINDS[kind].mail, { path: { id }, body: mailBody(kind, draft) }),

  mailConfigured: async () =>
    (await request<{ configured: boolean }>('GET', '/api/ob/mail/status')).configured,

  sentMails: async (kind: SendDocKind | 'statement', ids: string[]): Promise<SentMail[]> => {
    if (ids.length === 0) return [];
    const docType = kind === 'statement' ? 'statement' : SEND_KINDS[kind].docType;
    const res = await request<{
      sentMails: { docId: number; sentTo: string; sentAt: string; count: number }[];
    }>('GET', '/api/ob/sent-mails', { query: { docType, docIds: ids.join(',') } });
    return res.sentMails.map((m) => ({ ...m, docId: String(m.docId) }));
  },

  /** Sends one statement now (synchronous: errors come back at once). */
  sendStatement: (customerId: string, params: StatementParams, draft: MailDraft) =>
    request<{ sent: boolean; to: string[] }>('POST', '/api/ob/customers/{id}/statement/mail', {
      path: { id: customerId },
      body: {
        ...statementQuery(params),
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        message: draft.message,
        attachPdf: draft.attachPdf,
      },
    }),
};

export const sendQueries = {
  mailConfigured: () =>
    queryOptions({
      queryKey: ['send', 'mail-configured'],
      queryFn: sendApi.mailConfigured,
      staleTime: 60_000,
    }),
  sentMails: (kind: SendDocKind | 'statement', ids: string[]) =>
    queryOptions({
      queryKey: ['send', 'sent-mails', kind, ids],
      queryFn: () => sendApi.sentMails(kind, ids),
      enabled: ids.length > 0,
    }),
};
