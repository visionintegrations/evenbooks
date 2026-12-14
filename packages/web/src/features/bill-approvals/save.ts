/** How the bill form saves under bill approvals (`BillFormPage`). */
import { ds } from '@/data/source';
import type { BillInput } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { saveBillForApproval } from './api';

export interface BillSaveResult {
  id: string;
  billNo: string;
  /** Saved as a draft and (meant to be) submitted for approval. */
  submitted: boolean;
  /** The draft is saved but the submit failed: open the saved bill and show this. */
  submitError: string | null;
}

const approvalRequired = (err: unknown) =>
  err instanceof ApiError && err.codes.includes('BILL_APPROVAL_REQUIRED');

/**
 * `approval` is the form's own guess (bill-currency total vs the threshold). The engine compares the base-currency
 * total, so a foreign-currency bill can need approval when the form thinks not: on `BILL_APPROVAL_REQUIRED` the
 * bill is saved as a draft and submitted instead.
 */
export async function saveBillWithApproval(
  billId: string | null,
  input: BillInput,
  approval: boolean,
  deps: {
    saveBill: (id: string | null, input: BillInput) => Promise<{ id: string; billNo: string }>;
    saveForApproval: typeof saveBillForApproval;
  } = { saveBill: (id, i) => ds().saveBill(id, i), saveForApproval: saveBillForApproval },
): Promise<BillSaveResult> {
  if (!approval) {
    try {
      const r = await deps.saveBill(billId, input);
      return { ...r, submitted: false, submitError: null };
    } catch (err) {
      if (!approvalRequired(err)) throw err;
    }
  }
  const r = await deps.saveForApproval(billId, input);
  return { ...r, submitted: true };
}
