/** Engine calls for bill approvals (`/api/ob/bill-approvals`, `/api/ob/bills/{id}/...`). */
import { request } from '@/data/engine/http';
import { dimensions } from '@/data/engine/dimensions';
import { billBody } from '@/data/engine/purchases';
import { receiptBody } from '@/data/engine/purchase-orders';
import type { BillInput } from '@/data/types';
import { errorMessage } from '@/lib/api/errors';
import type { ApprovalSettings, ApprovalStatus } from './model';

export interface ApprovalRow {
  id: number;
  billId: number;
  status: ApprovalStatus;
  amount: string | number;
  currencyCode: string | null;
  requestedBy: number | null;
  requestedAt: string | null;
  decidedBy: number | null;
  decidedAt: string | null;
  note: string | null;
  createdAt?: string;
}

export interface BillApprovalState {
  billId: number;
  opened: boolean;
  status: ApprovalStatus | null;
  requiresApproval: boolean;
  history: ApprovalRow[];
}

export interface QueueRow extends ApprovalRow {
  billNumber: string | null;
  vendorName: string | null;
}

export const getApprovalSettings = () => request<ApprovalSettings>('GET', '/api/ob/bill-approvals/settings');

export const saveApprovalSettings = (s: ApprovalSettings) =>
  request<ApprovalSettings>('PUT', '/api/ob/bill-approvals/settings', {
    body: { enabled: s.enabled, threshold: s.threshold, allow_self_approval: s.allowSelfApproval },
  });

export const listApprovals = async (status?: ApprovalStatus) =>
  (await request<{ data: QueueRow[] }>('GET', '/api/ob/bill-approvals', { query: { status } })).data ?? [];

export const getBillApprovals = (id: string) =>
  request<BillApprovalState>('GET', '/api/ob/bills/{id}/approvals', { path: { id } });

const ACTIONS = {
  submit: '/api/ob/bills/{id}/submit-for-approval',
  approve: '/api/ob/bills/{id}/approve',
  reject: '/api/ob/bills/{id}/reject',
  withdraw: '/api/ob/bills/{id}/withdraw',
} as const;

const act = (id: string, name: keyof typeof ACTIONS, body: object = {}) =>
  request<BillApprovalState>('POST', ACTIONS[name], { path: { id }, body });

export const submitBill = (id: string) => act(id, 'submit');
export const approveBill = (id: string) => act(id, 'approve');
export const rejectBill = (id: string, note: string) => act(id, 'reject', { note });
export const withdrawBill = (id: string) => act(id, 'withdraw');

/**
 * Saves the bill as a draft (posts nothing), then submits it for approval. A failed submit does not throw:
 * the draft is saved, so the caller gets its id with `submitError` and must open that bill (a retry from the
 * new-bill form would create a duplicate). Engine only: sample data has no approvals (follow-up: a ds() seam).
 */
export async function saveBillForApproval(
  id: string | null,
  input: BillInput,
): Promise<{ id: string; billNo: string; submitError: string | null }> {
  const body = { ...billBody(input, await dimensions(), Boolean(id)), open: false };
  // Received purchase order lines go through the M7-3c wrapper (it appends them and passes `open` through).
  const poLines = input.purchaseOrderLines?.length ? receiptBody(input.purchaseOrderLines) : null;
  const saved = poLines
    ? id
      ? await request<{ id?: number; billNumber?: string }>('PUT', '/api/ob/bills/{id}', {
          path: { id },
          body: { ...body, purchaseOrderLines: poLines },
        })
      : await request<{ id?: number; billNumber?: string }>('POST', '/api/ob/bills', {
          body: { ...body, purchaseOrderLines: poLines },
        })
    : id
      ? await request<{ id?: number; billNumber?: string }>('PUT', '/api/bills/{id}', { path: { id }, body })
      : await request<{ id?: number; billNumber?: string }>('POST', '/api/bills', { body });
  const billId = String(saved.id ?? id);
  const billNo = saved.billNumber ?? input.billNo;
  try {
    await submitBill(billId);
    return { id: billId, billNo, submitError: null };
  } catch (err) {
    return { id: billId, billNo, submitError: errorMessage(err) };
  }
}
