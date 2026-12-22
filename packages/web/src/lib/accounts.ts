/**
 * Chart of accounts rules (spec 4.4 and 8), pure.
 * - QuickBooks shows an account type grouped one level above the engine's (Bank ← cash + bank, …). The mapping is
 *   the spec's section 8 table, which the engine's A3 catalogue groups also follow.
 * - The list shows sub-accounts indented under their parent, siblings ordered by number then name.
 */
import type { ComboOption } from '@/components/ui/combobox';
import type { Account } from '@/data/types';

export interface AccountGroup {
  label: string;
  types: string[];
}

/** QBO account types (spec 8) in QBO order, with the engine types each one covers. */
export const ACCOUNT_GROUPS: AccountGroup[] = [
  { label: 'Bank', types: ['cash', 'bank'] },
  { label: 'Accounts receivable (A/R)', types: ['accounts-receivable'] },
  { label: 'Other Current Assets', types: ['inventory', 'other-current-asset'] },
  { label: 'Fixed Assets', types: ['fixed-asset'] },
  { label: 'Other Assets', types: ['non-current-asset'] },
  { label: 'Accounts payable (A/P)', types: ['accounts-payable'] },
  { label: 'Credit Card', types: ['credit-card'] },
  { label: 'Other Current Liabilities', types: ['tax-payable', 'other-current-liability'] },
  { label: 'Long Term Liabilities', types: ['long-term-liability', 'non-current-liability'] },
  { label: 'Equity', types: ['equity'] },
  { label: 'Income', types: ['income'] },
  { label: 'Other Income', types: ['other-income'] },
  { label: 'Cost of Goods Sold', types: ['cost-of-goods-sold'] },
  { label: 'Expenses', types: ['expense'] },
  { label: 'Other Expense', types: ['other-expense'] },
];

/** QBO account type label for an engine type (falls back to the engine key). */
export function accountTypeLabel(engineType: string): string {
  return ACCOUNT_GROUPS.find((g) => g.types.includes(engineType))?.label ?? engineType;
}

const groupIndex = (engineType: string) => {
  const i = ACCOUNT_GROUPS.findIndex((g) => g.types.includes(engineType));
  return i < 0 ? ACCOUNT_GROUPS.length : i;
};

/** Listed first in the Category picker: what most purchase lines use. */
const EXPENSE_CATEGORY_TYPES = ['expense', 'other-expense', 'cost-of-goods-sold'];
/** Expense / credit-card expense payment accounts (engine SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES, QBO subset). */
export const EXPENSE_PAYMENT_TYPES = ['bank', 'cash', 'credit-card'];
/** Check and Pay bills: bank accounts only (the engine's bill payment also takes cash). */
export const CHECK_PAYMENT_TYPES = ['bank', 'cash'];

/** The engine's stable slug for the Undeposited Funds system account (never matched by display name). */
export const UNDEPOSITED_FUNDS_SLUG = 'undeposited-funds';
export const isUndepositedFunds = (a: { slug?: string | null }) => a.slug === UNDEPOSITED_FUNDS_SLUG;

/**
 * Whether the engine accepts the account on a purchase line: a loan, asset, liability, equity or bank account is
 * fine; receivable, payable, opening balance equity and the paying account itself are not.
 */
export const lineAccountAllowed = (a: Account, payAccountId = '') =>
  a.active &&
  a.id !== payAccountId &&
  a.slug !== 'opening-balance-equity' &&
  a.accountType !== 'accounts-receivable' &&
  a.accountType !== 'accounts-payable';

export interface AccountRow extends Account {
  depth: number;
  /** "Parent:Child" (QBO full name). */
  fullName: string;
}

const bySibling = (a: Account, b: Account) =>
  (a.code || '￿').localeCompare(b.code || '￿', undefined, { numeric: true }) || a.name.localeCompare(b.name);

/**
 * Accounts in display order: by QBO type group, then each parent followed by its sub-accounts (depth-first).
 * A sub-account whose parent is not in the list (e.g. filtered out) shows at the top level with its full name.
 */
export function accountTree(accounts: Account[], all: Account[] = accounts): AccountRow[] {
  const byId = new Map(all.map((a) => [a.id, a]));
  const present = new Set(accounts.map((a) => a.id));
  const fullName = (a: Account): string => {
    const names = [a.name];
    const seen = new Set([a.id]);
    let p = a.parentId ? byId.get(a.parentId) : undefined;
    while (p && !seen.has(p.id)) {
      names.unshift(p.name);
      seen.add(p.id);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    return names.join(':');
  };
  const children = new Map<string, Account[]>();
  const roots: Account[] = [];
  for (const a of accounts) {
    if (a.parentId && present.has(a.parentId) && a.parentId !== a.id) {
      children.set(a.parentId, [...(children.get(a.parentId) ?? []), a]);
    } else roots.push(a);
  }
  const out: AccountRow[] = [];
  const visit = (a: Account, depth: number, seen: Set<string>) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    out.push({ ...a, depth, fullName: fullName(a) });
    for (const c of [...(children.get(a.id) ?? [])].sort(bySibling)) visit(c, depth + 1, seen);
  };
  const seen = new Set<string>();
  roots
    .sort((a, b) => groupIndex(a.accountType) - groupIndex(b.accountType) || bySibling(a, b))
    .forEach((r) => visit(r, 0, seen));
  return out;
}

/** Accounts that can be the parent of a new/edited account: same engine type, active, not itself or below it. */
export function parentChoices(accounts: Account[], accountType: string, selfId: string | null): Account[] {
  const below = new Set<string>();
  if (selfId) {
    below.add(selfId);
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of accounts)
        if (a.parentId && below.has(a.parentId) && !below.has(a.id)) {
          below.add(a.id);
          grew = true;
        }
    }
  }
  return accounts.filter((a) => a.accountType === accountType && a.active && !below.has(a.id));
}

export type AccountStatusFilter = 'active' | 'inactive' | 'all';

export function filterAccounts(
  rows: AccountRow[],
  opts: { status: AccountStatusFilter; search: string },
): AccountRow[] {
  const s = opts.search.trim().toLowerCase();
  return rows.filter(
    (a) =>
      (opts.status === 'all' || (opts.status === 'active' ? a.active : !a.active)) &&
      (!s || a.fullName.toLowerCase().includes(s) || a.code.toLowerCase().includes(s)),
  );
}

/**
 * Category picker options: the allowed accounts, expense accounts first. The rest follow as hidden options, so a
 * saved line on an inactive (or otherwise not offered) account still shows its name.
 */
export function categoryAccountOptions(
  accounts: Account[],
  allowed: (a: Account) => boolean = (a) => lineAccountAllowed(a),
): ComboOption[] {
  const options = (list: Account[], hidden?: boolean): ComboOption[] =>
    accountTree(list, accounts).map((a) => ({
      value: a.id,
      label: a.fullName,
      sub: accountTypeLabel(a.accountType),
      ...(hidden ? { hidden } : {}),
    }));
  const offered = accounts.filter(allowed);
  const expense = (a: Account) => EXPENSE_CATEGORY_TYPES.includes(a.accountType);
  return [
    ...options(offered.filter(expense)),
    ...options(offered.filter((a) => !expense(a))),
    ...options(
      accounts.filter((a) => !allowed(a)),
      true,
    ),
  ];
}
