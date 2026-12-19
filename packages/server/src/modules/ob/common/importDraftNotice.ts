import { ImportMappingAttr } from '@/modules/Import/interfaces';

/**
 * Bills, invoices and receipts are saved as drafts, with no ledger entries,
 * unless the file says otherwise in the column mapped to this field.
 */
const POSTING_FIELD: Record<string, { field: string; noun: string }> = {
  bill: { field: 'open', noun: 'bills' },
  saleinvoice: { field: 'delivered', noun: 'invoices' },
  salereceipt: { field: 'closed', noun: 'receipts' },
};

/**
 * Tells how many of the imported documents will be drafts, in plain words.
 * `documents` are the documents that will be saved (one per document, not per
 * line of the file). A document is a draft when its posting field is not true,
 * whether the column is unmapped or the cell is blank or "no". Returns null
 * when the resource has no draft state or no document is a draft.
 */
export const getImportDraftNotice = (
  resource: string,
  mapping: ImportMappingAttr[],
  documents: Record<string, any>[],
): { draftCount: number; draftNotice: string } | null => {
  const rule =
    POSTING_FIELD[
      String(resource)
        .replace(/[^a-z]/gi, '')
        .toLowerCase()
    ];
  if (!rule || documents.length === 0) return null;

  const mapped = mapping.some((attr) => !attr.group && attr.to === rule.field);
  const draftCount = documents.filter(
    (doc) => doc?.[rule.field] !== true,
  ).length;
  if (draftCount === 0) return null;

  const total = documents.length;
  const subject =
    draftCount === total
      ? `All ${total} ${rule.noun}`
      : `${draftCount} of ${total} ${rule.noun}`;
  const reason = mapped
    ? `The "${rule.field}" cell of those is blank or no.`
    : `To post them on import, map a column to "${rule.field}".`;
  return {
    draftCount,
    draftNotice: `${subject} will be saved as drafts. Drafts do not post to the books until they are opened. ${reason}`,
  };
};
