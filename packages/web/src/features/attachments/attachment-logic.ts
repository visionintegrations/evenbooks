/**
 * M8 P7 attachments (design/m8-p7-register-attachments.md), pure rules for the boxes and the Attachments page.
 */
import type { AttachmentFile, AttachmentLink } from '@/data/attachment-wire';

/** Per-file limit, as the form boxes say. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why a picked file cannot be uploaded, or null. */
export function uploadProblem(file: { name: string; size: number }): string | null {
  if (file.size <= 0) return `${file.name} is empty.`;
  if (file.size > MAX_ATTACHMENT_BYTES) return `${file.name} is larger than 20 MB.`;
  return null;
}

const KIND_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  SaleEstimate: 'Estimate',
  SaleReceipt: 'Sales receipt',
  CreditNote: 'Credit memo',
  PaymentReceived: 'Payment',
  Bill: 'Bill',
  BillPayment: 'Bill payment',
  VendorCredit: 'Vendor credit',
  Expense: 'Expense',
  ManualJournal: 'Journal entry',
  Customer: 'Customer',
  Vendor: 'Vendor',
};

/** "Invoice 1001", "Customer Smith Wedding", "Expense" (no number). */
export function linkText(link: AttachmentLink): string {
  const kind = KIND_LABELS[link.modelRef] ?? link.modelRef;
  return link.label ? `${kind} ${link.label}` : kind;
}

/** The screen of the record a file is attached to; null when it has none yet. */
export function linkHref(link: Pick<AttachmentLink, 'modelRef' | 'modelId'>): string | null {
  const id = encodeURIComponent(link.modelId);
  switch (link.modelRef) {
    case 'SaleInvoice':
      return `/invoices/${id}`;
    case 'SaleEstimate':
      return `/estimates/${id}`;
    case 'PaymentReceived':
      return `/payments/${id}`;
    case 'Bill':
      return `/bills/${id}`;
    case 'BillPayment':
      return `/bill-payments/${id}`;
    case 'Expense':
      return `/expenses/${id}`;
    case 'ManualJournal':
      return `/journal-entries/${id}`;
    case 'Customer':
      return `/customers/${id}`;
    case 'Vendor':
      return `/vendors/${id}`;
    default:
      return null;
  }
}

export type AttachmentShow = 'all' | 'linked' | 'unlinked';

/** The Attachments page list: by name or record text, and linked/unlinked. */
export function filterAttachments(
  files: AttachmentFile[],
  f: { search?: string; show?: AttachmentShow },
): AttachmentFile[] {
  const needle = (f.search ?? '').trim().toLowerCase();
  return files.filter((file) => {
    if (f.show === 'linked' && !file.links.length) return false;
    if (f.show === 'unlinked' && file.links.length) return false;
    if (!needle) return true;
    return [file.name, ...file.links.map(linkText)].some((t) => t.toLowerCase().includes(needle));
  });
}

/** Keys a form sends: every file in the box, in order, once. */
export function attachmentKeys(files: AttachmentFile[]): string[] {
  return [...new Set(files.map((f) => f.key))];
}

/** Message for an upload failure (no storage on the server is the usual one). */
export function uploadErrorMessage(err: unknown, name: string): string {
  const status = (err as { status?: number } | null)?.status;
  if (status === 500 || status === 503)
    return `${name} could not be stored. File storage may not be set up on this server.`;
  const message = err instanceof Error && err.message ? err.message : 'Upload failed.';
  return `${name}: ${message}`;
}
