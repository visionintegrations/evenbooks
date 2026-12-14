/**
 * M8 P7 attachments: wire shapes shared by the transaction mappers (`engine/invoices.ts`, `engine/purchases.ts`) and
 * `data/attachments.ts`. No imports, so the engine mappers can use it without an import cycle.
 */
/** Engine model refs (`document_links.model_ref`) the web attaches files to. */
export type AttachmentModelRef =
  | 'SaleInvoice'
  | 'SaleEstimate'
  | 'SaleReceipt'
  | 'CreditNote'
  | 'PaymentReceived'
  | 'Bill'
  | 'BillPayment'
  | 'VendorCredit'
  | 'Expense'
  | 'ManualJournal'
  | 'Customer'
  | 'Vendor';

export interface AttachmentLink {
  modelRef: string;
  modelId: string;
  /** Number or name of the record ('' when it has none). */
  label: string;
}

export interface AttachmentFile {
  key: string;
  name: string;
  /** Bytes. */
  size: number;
  mimeType: string;
  /** ISO time; null when unknown (a file just uploaded on a form). */
  uploadedAt: string | null;
  links: AttachmentLink[];
}

export interface RawAttachment {
  key: string;
  originName?: string | null;
  size?: number | string | null;
  mimeType?: string | null;
  createdAt?: string | null;
  links?: { modelRef: string; modelId: number | string; label?: string | null }[] | null;
}

export function mapAttachment(r: RawAttachment): AttachmentFile {
  return {
    key: r.key,
    name: r.originName ?? '',
    size: Number(r.size ?? 0),
    mimeType: r.mimeType ?? '',
    uploadedAt: r.createdAt ?? null,
    links: (r.links ?? []).map((l) => ({
      modelRef: l.modelRef,
      modelId: String(l.modelId),
      label: l.label ?? '',
    })),
  };
}

/** The `attachments` of a transaction detail GET (expense, bill, invoice). */
export function mapAttachments(raw: RawAttachment[] | null | undefined): AttachmentFile[] {
  return (raw ?? []).filter((r) => r && r.key).map(mapAttachment);
}

/**
 * The `attachments` field of a transaction body. On edit the engine treats the list as complete (files left out are
 * unlinked), so forms always send it; `undefined` (a caller that does not manage files) sends nothing.
 */
export function attachmentsBody(keys: string[] | undefined): { attachments?: { key: string }[] } {
  return keys === undefined ? {} : { attachments: keys.map((key) => ({ key })) };
}
