/** B1 customer deposits / retainers (`/api/ob/customer-deposits`, design/b1-deposits-retainers.md). */
import { DEPOSIT_LIST_LIMIT } from '../types';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  ApplyDepositInput,
  CustomerDeposit,
  CustomerDepositInput,
  CustomerDepositStatus,
  RefundDepositInput,
} from '../types';
import { request } from './http';

export interface RawDeposit {
  id: number;
  customerId: number;
  customerName?: string | null;
  depositDate: string;
  referenceNo?: string | null;
  paymentMethod?: string | null;
  memo?: string | null;
  depositAccountId: number;
  liabilityAccountId: number;
  amount: number | string;
  applied?: number | string;
  refunded?: number | string;
  remaining?: number | string;
  status?: CustomerDepositStatus;
  allocations?: RawAllocation[];
}

interface RawAllocation {
  id: number;
  type: 'invoice' | 'refund';
  invoiceId?: number | null;
  accountId?: number | null;
  date: string;
  amount: number | string;
  referenceNo?: string | null;
  voidedAt?: string | null;
}

const id = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));

export function mapDeposit(r: RawDeposit): CustomerDeposit {
  const amount = toCents(r.amount);
  return {
    id: String(r.id),
    customerId: String(r.customerId),
    customerName: r.customerName ?? '',
    depositDate: String(r.depositDate).slice(0, 10),
    referenceNo: str(r.referenceNo) ?? '',
    paymentMethod: str(r.paymentMethod) ?? '',
    memo: str(r.memo) ?? '',
    depositAccountId: String(r.depositAccountId),
    liabilityAccountId: String(r.liabilityAccountId),
    amount,
    applied: toCents(r.applied),
    refunded: toCents(r.refunded),
    remaining: r.remaining === undefined ? amount : toCents(r.remaining),
    status: r.status ?? 'open',
    allocations: (r.allocations ?? []).map((a) => ({
      id: String(a.id),
      type: a.type,
      invoiceId: id(a.invoiceId),
      accountId: id(a.accountId),
      date: String(a.date).slice(0, 10),
      amount: toCents(a.amount),
      referenceNo: str(a.referenceNo) ?? '',
      voided: Boolean(a.voidedAt),
    })),
  };
}

export function depositBody(input: CustomerDepositInput): Record<string, unknown> {
  return {
    customerId: Number(input.customerId),
    depositDate: input.depositDate,
    amount: centsToNumber(input.amount),
    depositAccountId: Number(input.depositAccountId),
    ...(input.liabilityAccountId ? { liabilityAccountId: Number(input.liabilityAccountId) } : {}),
    referenceNo: input.referenceNo || undefined,
    paymentMethod: input.paymentMethod || undefined,
    memo: input.memo || undefined,
  };
}

export function applyBody(input: ApplyDepositInput): Record<string, unknown> {
  return {
    date: input.date,
    entries: input.entries
      .filter((e) => e.amount > 0)
      .map((e) => ({ invoiceId: Number(e.invoiceId), amount: centsToNumber(e.amount) })),
  };
}

export function refundBody(input: RefundDepositInput): Record<string, unknown> {
  return {
    date: input.date,
    accountId: Number(input.accountId),
    amount: centsToNumber(input.amount),
    referenceNo: input.referenceNo || undefined,
    memo: input.memo || undefined,
  };
}

export async function customerDepositSettings(): Promise<{ liabilityAccountId: string | null }> {
  const res = await request<{ liabilityAccount?: { id: number } | null }>(
    'GET',
    '/api/ob/customer-deposits/settings',
  );
  return { liabilityAccountId: res.liabilityAccount ? String(res.liabilityAccount.id) : null };
}

export async function listCustomerDeposits(
  opts: { customerId?: string; onlyOpen?: boolean } = {},
): Promise<CustomerDeposit[]> {
  const res = await request<{ deposits: RawDeposit[] }>('GET', '/api/ob/customer-deposits', {
    query: {
      page: 1,
      page_size: DEPOSIT_LIST_LIMIT,
      customer_id: opts.customerId,
      only_open: opts.onlyOpen ? true : undefined,
    },
  });
  return (res.deposits ?? []).map(mapDeposit);
}

export async function getCustomerDeposit(depositId: string): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('GET', '/api/ob/customer-deposits/{id}', { path: { id: depositId } }),
  );
}

export async function saveCustomerDeposit(input: CustomerDepositInput): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('POST', '/api/ob/customer-deposits', { body: depositBody(input) }),
  );
}

export async function applyCustomerDeposit(
  depositId: string,
  input: ApplyDepositInput,
): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('POST', '/api/ob/customer-deposits/{id}/apply', {
      path: { id: depositId },
      body: applyBody(input),
    }),
  );
}

export async function refundCustomerDeposit(
  depositId: string,
  input: RefundDepositInput,
): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('POST', '/api/ob/customer-deposits/{id}/refund', {
      path: { id: depositId },
      body: refundBody(input),
    }),
  );
}

export async function voidCustomerDeposit(depositId: string): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('POST', '/api/ob/customer-deposits/{id}/void', {
      path: { id: depositId },
      body: {},
    }),
  );
}

export async function voidDepositAllocation(allocationId: string): Promise<CustomerDeposit> {
  return mapDeposit(
    await request<RawDeposit>('POST', '/api/ob/customer-deposit-allocations/{id}/void', {
      path: { id: allocationId },
      body: {},
    }),
  );
}
