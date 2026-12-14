/**
 * M8 P7 account register (design/m8-p7-register-attachments.md), pure.
 *
 * The register is the Evenbooks transaction report for one account (`/api/ob/reports/transactions`, grouped by
 * account, with the beginning balance): its lines carry a normal-signed amount (positive raises the balance) and the
 * running balance. Here they become register rows with the amount in the increase or decrease column.
 */
import { toCents } from '@/lib/api/normalize';
import { addDays, todayIso } from '@/lib/dates';
import type { Cents } from '@/lib/money';
import type { ReportRow, ReportTable } from '@/features/reports/report-model';
import { transactionHref } from '@/features/reports/viewer-search';

export interface RegisterRow {
  id: string;
  date: string;
  type: string;
  refNo: string;
  payee: string;
  memo: string;
  /** The other account, or "-Split-" (QBO wording). */
  account: string;
  /** Raises the balance (Deposit, Charge, Increase); null on the other side. */
  increase: Cents | null;
  /** Lowers the balance (Payment, Decrease); null on the other side. */
  decrease: Cents | null;
  balance: Cents;
  link: { referenceType: string; referenceId: string } | null;
  /** The beginning balance row (no amounts, no link). */
  opening?: boolean;
}

export interface RegisterData {
  rows: RegisterRow[];
  beginning: Cents;
  ending: Cents;
  /** Engine notice when the line cap cut the register. */
  notice?: string;
}

/** Column labels by engine account type, in QBO order (decrease first for bank, increase first for card). */
export interface RegisterColumns {
  increase: string;
  decrease: string;
  /** Which money column comes first. */
  first: 'increase' | 'decrease';
}

export function registerColumns(accountType: string): RegisterColumns {
  switch (accountType) {
    case 'bank':
    case 'cash':
      return { decrease: 'Payment', increase: 'Deposit', first: 'decrease' };
    case 'credit-card':
      return { increase: 'Charge', decrease: 'Payment', first: 'increase' };
    case 'accounts-receivable':
      return { increase: 'Charge', decrease: 'Payment', first: 'increase' };
    case 'accounts-payable':
      return { increase: 'Billed', decrease: 'Paid', first: 'increase' };
    default:
      return { increase: 'Increase', decrease: 'Decrease', first: 'decrease' };
  }
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

function lineRow(r: ReportRow): RegisterRow {
  const amount = toCents(r.cells.amount);
  return {
    id: r.id,
    date: text(r.cells.date).slice(0, 10),
    type: text(r.cells.transactionType),
    refNo: text(r.cells.num),
    payee: text(r.cells.name),
    memo: text(r.cells.memo),
    account: text(r.cells.split),
    increase: amount > 0 ? amount : null,
    decrease: amount < 0 ? -amount : null,
    balance: toCents(r.cells.balance),
    link: r.link ?? null,
  };
}

/** Flattens the one-account transaction report into register rows (date order, as the engine sends them). */
export function registerFromReport(table: ReportTable): RegisterData {
  const rows: RegisterRow[] = [];
  let beginning: Cents = 0;
  let ending: Cents = 0;
  const walk = (list: ReportRow[]) => {
    for (const r of list) {
      if (r.kind === 'section') {
        walk(r.children ?? []);
      } else if (r.kind === 'data') {
        if (r.id.endsWith('_opening')) {
          beginning = toCents(r.cells.balance);
          rows.push({
            id: r.id,
            date: '',
            type: '',
            refNo: '',
            payee: '',
            memo: 'Beginning balance',
            account: '',
            increase: null,
            decrease: null,
            balance: beginning,
            link: null,
            opening: true,
          });
        } else rows.push(lineRow(r));
      } else if (r.kind === 'total' && r.id.startsWith('account_')) {
        ending = toCents(r.cells.amount);
      }
    }
  };
  walk(table.rows);
  // A register with no lines in the period and no beginning balance has no total row.
  if (!table.rows.some((r) => r.kind === 'section')) ending = beginning;
  return { rows, beginning, ending, ...(table.notice ? { notice: table.notice } : {}) };
}

export type RegisterPeriod = 'all' | 'this-month' | 'this-quarter' | 'this-year' | 'last-year' | 'custom';

export const REGISTER_PERIODS: { value: RegisterPeriod; label: string }[] = [
  { value: 'all', label: 'All dates' },
  { value: 'this-month', label: 'This month' },
  { value: 'this-quarter', label: 'This quarter' },
  { value: 'this-year', label: 'This year' },
  { value: 'last-year', label: 'Last year' },
  { value: 'custom', label: 'Custom' },
];

/** Date range for a period ('' = open-ended). `custom` keeps the given dates. */
export function periodRange(
  period: RegisterPeriod,
  today: string = todayIso(),
  custom: { from?: string; to?: string } = {},
): { from: string; to: string } {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthEnd = (year: number, month: number) =>
    addDays(`${month === 12 ? year + 1 : year}-${pad(month === 12 ? 1 : month + 1)}-01`, -1);
  switch (period) {
    case 'all':
      return { from: '', to: '' };
    case 'this-month':
      return { from: `${y}-${pad(m)}-01`, to: monthEnd(y, m) };
    case 'this-quarter': {
      const q0 = Math.floor((m - 1) / 3) * 3 + 1;
      return { from: `${y}-${pad(q0)}-01`, to: monthEnd(y, q0 + 2) };
    }
    case 'this-year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'last-year':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'custom':
      return { from: custom.from ?? '', to: custom.to ?? '' };
  }
}

export interface RegisterFilter {
  /** Payee, memo, ref no. or account; case-insensitive. */
  search?: string;
  /** Transaction type label ('' = all). */
  type?: string;
  newestFirst?: boolean;
}

/**
 * The rows to show: the type and text filters narrow the lines without changing their running balances (the
 * beginning balance row stays, unfiltered); newest first reverses the order with the beginning balance last.
 */
export function filterRegister(rows: RegisterRow[], f: RegisterFilter): RegisterRow[] {
  const needle = (f.search ?? '').trim().toLowerCase();
  const kept = rows.filter((r) => {
    if (r.opening) return true;
    if (f.type && r.type !== f.type) return false;
    if (!needle) return true;
    return [r.payee, r.memo, r.refNo, r.account, r.type].some((v) => v.toLowerCase().includes(needle));
  });
  return f.newestFirst ? [...kept].reverse() : kept;
}

/** Distinct transaction types in the register, sorted, for the type filter. */
export function registerTypes(rows: RegisterRow[]): string[] {
  return [...new Set(rows.filter((r) => !r.opening && r.type).map((r) => r.type))].sort((a, b) =>
    a.localeCompare(b),
  );
}

/** The screen a register line opens; null when the transaction has no screen yet. */
export function registerHref(link: RegisterRow['link']): string | null {
  if (!link) return null;
  const id = encodeURIComponent(link.referenceId);
  if (link.referenceType === 'ManualJournal') return `/journal-entries/${id}`;
  // M8 P6 screens: a received payment and a bill payment open where they can be edited or voided.
  if (link.referenceType === 'PaymentReceive') return `/payments/${id}`;
  if (link.referenceType === 'BillPayment') return `/bill-payments/${id}`;
  return transactionHref(link);
}

/** Accounts that have a register: balance-sheet accounts (QBO "View register"). */
export function hasRegister(account: { balanceSheet: boolean }): boolean {
  return account.balanceSheet;
}
