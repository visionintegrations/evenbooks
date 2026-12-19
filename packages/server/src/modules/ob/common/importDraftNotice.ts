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
 * Returns null when the resource has no draft state or the column is mapped.
 */
export const getImportDraftNotice = (
  resource: string,
  mapping: ImportMappingAttr[],
  createdCount: number,
): { draftCount: number; draftNotice: string } | null => {
  const rule =
    POSTING_FIELD[
      String(resource)
        .replace(/[^a-z]/gi, '')
        .toLowerCase()
    ];
  if (!rule || createdCount <= 0) return null;
  if (mapping.some((attr) => !attr.group && attr.to === rule.field))
    return null;

  const many =
    createdCount === 1
      ? `1 of the ${rule.noun}`
      : `All ${createdCount} ${rule.noun}`;
  return {
    draftCount: createdCount,
    draftNotice: `${many} will be saved as drafts. Drafts do not post to the books until they are opened. To post them on import, map a column to "${rule.field}".`,
  };
};
