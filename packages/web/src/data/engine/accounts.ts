/**
 * Engine chart of accounts (`/api/accounts`) and the A3 detail-type catalogue (`/api/ob/account-detail-types`).
 */
import { ApiError } from '@/lib/api/errors';
import { bool, str, toCents } from '@/lib/api/normalize';
import type { Account, AccountInput, AccountTypeInfo, DetailType } from '../types';
import { request } from './http';

export interface RawAccount {
  id: number;
  name: string;
  code?: string | null;
  accountType: string;
  detailType?: string | null;
  parentAccountId?: number | null;
  description?: string | null;
  active?: boolean | number;
  amount?: number | null;
  isBalanceSheetAccount?: boolean;
  isSystemAccount?: boolean | number;
  predefined?: boolean | number;
  currencyCode?: string | null;
  slug?: string | null;
}

const BALANCE_SHEET_ROOTS = ['asset', 'liability', 'equity'];

export function mapAccount(a: RawAccount & { accountRootType?: string }): Account {
  const balanceSheet =
    a.isBalanceSheetAccount ?? (a.accountRootType ? BALANCE_SHEET_ROOTS.includes(a.accountRootType) : false);
  return {
    id: String(a.id),
    name: a.name,
    code: str(a.code) ?? '',
    accountType: a.accountType,
    detailType: str(a.detailType) ?? null,
    parentId: a.parentAccountId ? String(a.parentAccountId) : null,
    description: str(a.description) ?? '',
    active: a.active === undefined || bool(a.active),
    balance: a.amount === null || a.amount === undefined ? null : toCents(a.amount),
    balanceSheet,
    system: bool(a.predefined),
    currency: str(a.currencyCode) ?? null,
    slug: str(a.slug) ?? null,
  };
}

const rowsOf = (res: RawAccount[] | { accounts?: RawAccount[] }) =>
  Array.isArray(res) ? res : (res.accounts ?? []);

/**
 * Every account, active and inactive. The engine lists them in separate calls; the inactive call also returns
 * active ancestors (for its tree), so rows are deduped by id and the active list wins.
 */
export async function listAccounts(): Promise<Account[]> {
  const [active, inactive] = await Promise.all([
    request<RawAccount[] | { accounts: RawAccount[] }>('GET', '/api/accounts', {
      query: { structure: 'flat' },
    }),
    request<RawAccount[] | { accounts: RawAccount[] }>('GET', '/api/accounts', {
      query: { structure: 'flat', only_inactive: true },
    }),
  ]);
  const byId = new Map<string, Account>();
  for (const a of rowsOf(active)) byId.set(String(a.id), mapAccount(a));
  for (const a of rowsOf(inactive)) {
    const m = mapAccount(a);
    if (!byId.has(m.id) && !m.active) byId.set(m.id, m);
  }
  return [...byId.values()];
}

interface RawAccountType {
  key: string;
  label: string;
  rootType: string;
  balanceSheet?: boolean;
}

export async function listAccountTypes(): Promise<AccountTypeInfo[]> {
  const rows = await request<RawAccountType[]>('GET', '/api/accounts/types');
  return rows.map((t) => ({
    key: t.key,
    label: t.label,
    rootType: t.rootType,
    balanceSheet: Boolean(t.balanceSheet),
  }));
}

let detailTypesPromise: Promise<DetailType[] | null> | null = null;

/** A3 catalogue, or null when A3 is not installed (404, cached for the session). */
export function listDetailTypes(): Promise<DetailType[] | null> {
  detailTypesPromise ??= request<{ detailTypes: DetailType[] }>('GET', '/api/ob/account-detail-types')
    .then((res) =>
      (res.detailTypes ?? []).map((d) => ({
        key: d.key,
        label: d.label,
        description: d.description ?? '',
        accountTypes: d.accountTypes ?? [],
        isDefaultFor: d.isDefaultFor ?? [],
      })),
    )
    .catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      detailTypesPromise = null;
      throw err;
    });
  return detailTypesPromise;
}

export function resetDetailTypes(): void {
  detailTypesPromise = null;
}

/**
 * Body for POST/PUT /api/accounts (`CreateAccountDTO` / `EditAccountDTO`). `detailType` only with A3 (the pipe
 * would drop it anyway on an older engine). A blank number is omitted on create (the DTO wants 3-6 characters
 * when present) and sent as null on edit: an omitted `code` keeps the old number, null clears it. `currencyCode`
 * (M8-FX) only on create.
 */
export function accountBody(
  input: AccountInput,
  opts: { detailTypes: boolean; editing?: boolean },
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: input.name.trim(),
    accountType: input.accountType,
    description: input.description.trim(),
    parentAccountId: input.parentId ? Number(input.parentId) : null,
  };
  if (input.code.trim()) body.code = input.code.trim();
  else if (opts.editing) body.code = null;
  if (opts.detailTypes) body.detailType = input.detailType || null;
  // M8-FX: a foreign currency is set on create only (the engine's edit DTO has none); omitted = home.
  if (!opts.editing && input.currency) body.currencyCode = input.currency;
  return body;
}

export async function saveAccount(id: string | null, input: AccountInput): Promise<{ id: string }> {
  const body = accountBody(input, {
    detailTypes: (await listDetailTypes()) !== null,
    editing: Boolean(id),
  });
  const saved = id
    ? await request<RawAccount>('PUT', '/api/accounts/{id}', { path: { id }, body })
    : await request<RawAccount>('POST', '/api/accounts', { body });
  return { id: String(saved.id ?? id) };
}

export async function setAccountActive(id: string, active: boolean): Promise<void> {
  await request<unknown>('POST', active ? '/api/accounts/{id}/activate' : '/api/accounts/{id}/inactivate', {
    path: { id },
  });
}
