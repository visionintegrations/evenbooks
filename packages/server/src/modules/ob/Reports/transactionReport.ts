import { Milli, ZERO, milliToNumber, normalAmount, sumMilli } from './money';
import {
  AccountInfo,
  LedgerRow,
  ReportColumn,
  ReportRow,
  transactionTypeLabel,
} from './report.types';

/** All lines of one transaction (for the Split column). */
export interface TransactionLine {
  id: number;
  accountId: number;
  debit: Milli;
  credit: Milli;
}

export const txnKey = (referenceType: string, referenceId: number) =>
  `${referenceType}:${referenceId}`;

export const SPLIT_LABEL = '-Split-';

/** The most lines one transaction report returns (the response says when it cut). */
export const MAX_TRANSACTION_LINES = 10000;

/** Normal-signed balances of `ids` from already-filtered earlier ledger rows. */
export const openingsFromRows = (
  rows: LedgerRow[],
  accounts: Map<number, AccountInfo>,
  ids: number[],
): Map<number, Milli> => {
  const out = new Map<number, Milli>(ids.map((id) => [id, ZERO]));
  rows.forEach((r) => {
    const account = accounts.get(r.accountId);
    if (!account || !out.has(r.accountId)) return;
    out.set(
      r.accountId,
      out.get(r.accountId)! + normalAmount(r.debit, r.credit, account.normal),
    );
  });
  return out;
};

export interface TransactionReportInput {
  rows: LedgerRow[];
  accounts: Map<number, AccountInfo>;
  /** Every line of each transaction in `rows`, keyed by `txnKey`. */
  transactionLines: Map<string, TransactionLine[]>;
  groupBy: 'account' | 'contact' | 'none';
  layout: 'lines' | 'transactions';
  /** Beginning balances by account (Balance Sheet Detail); normal-signed. */
  openings?: Map<number, Milli>;
  maxRows?: number;
  /** Lines found when `rows` is already cut (the database applied the limit). */
  totalRows?: number;
}

const accountName = (accounts: Map<number, AccountInfo>, id: number) =>
  accounts.get(id)?.name ?? `Account ${id}`;

/** Report order: date, then type, transaction, line index and id (the database query sorts the same way). */
export const byDate = (a: LedgerRow, b: LedgerRow) =>
  a.date.localeCompare(b.date) ||
  a.referenceType.localeCompare(b.referenceType) ||
  a.referenceId - b.referenceId ||
  (a.index ?? 0) - (b.index ?? 0) ||
  a.id - b.id;

/** The Split column: the account(s) on the other side of the transaction. */
export const splitLabel = (
  row: { id: number; debit: Milli; credit: Milli },
  lines: TransactionLine[] | undefined,
  accounts: Map<number, AccountInfo>,
): string => {
  if (!lines) return '';
  const isDebit = row.debit - row.credit > ZERO;
  const others = new Set(
    lines
      .filter((l) => l.id !== row.id)
      .filter((l) => (isDebit ? l.credit > l.debit : l.debit > l.credit))
      .map((l) => l.accountId),
  );
  if (others.size === 0) return '';
  if (others.size > 1) return SPLIT_LABEL;
  return accountName(accounts, [...others][0]);
};

/**
 * One row per transaction: amount = total debits (= credits); the account is
 * the line carrying the whole amount (A/R on an invoice, bank on an expense).
 */
export const summariseTransaction = (
  lines: TransactionLine[],
  accounts: Map<number, AccountInfo>,
): { amount: Milli; account: string; split: string } => {
  const amount = sumMilli(lines.map((l) => l.debit));
  const sideTotals = new Map<string, Milli>();
  lines.forEach((l) => {
    const side = l.debit > l.credit ? 'D' : 'C';
    const key = `${side}:${l.accountId}`;
    sideTotals.set(
      key,
      (sideTotals.get(key) ?? ZERO) +
        (l.debit > l.credit ? l.debit - l.credit : l.credit - l.debit),
    );
  });
  const full = [...sideTotals.entries()].find(([, v]) => v === amount);
  if (!full) return { amount, account: SPLIT_LABEL, split: SPLIT_LABEL };
  const [side, id] = full[0].split(':');
  const other = new Set(
    [...sideTotals.keys()]
      .filter((k) => !k.startsWith(`${side}:`))
      .map((k) => Number(k.split(':')[1])),
  );
  const split =
    other.size === 1
      ? accountName(accounts, [...other][0])
      : other.size > 1
        ? SPLIT_LABEL
        : '';
  return { amount, account: accountName(accounts, Number(id)), split };
};

const LINE_COLUMNS: ReportColumn[] = [
  { key: 'date', label: 'Date', type: 'date' },
  { key: 'transaction_type', label: 'Transaction type', type: 'text' },
  { key: 'num', label: 'No.', type: 'text' },
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'memo', label: 'Memo/Description', type: 'text' },
  { key: 'account', label: 'Account', type: 'text' },
  { key: 'split', label: 'Split', type: 'text' },
  { key: 'amount', label: 'Amount', type: 'money' },
  { key: 'balance', label: 'Balance', type: 'money' },
];

export const buildTransactionReport = (
  input: TransactionReportInput,
): {
  columns: ReportColumn[];
  rows: ReportRow[];
  total: Milli;
  truncated: boolean;
  totalLines: number;
  shownLines: number;
} => {
  const { accounts, transactionLines } = input;
  const maxRows = input.maxRows ?? MAX_TRANSACTION_LINES;
  const sorted = [...input.rows].sort(byDate);
  const rows = sorted.length > maxRows ? sorted.slice(0, maxRows) : sorted;
  const totalLines = Math.max(input.totalRows ?? 0, sorted.length);
  const truncated = totalLines > rows.length;

  if (input.layout === 'transactions') {
    return {
      ...transactionsLayout(rows, input),
      truncated,
      totalLines,
      shownLines: rows.length,
    };
  }

  const lineCells = (row: LedgerRow, amount: Milli, balance: Milli) => ({
    date: row.date,
    transaction_type: transactionTypeLabel(
      row.referenceType,
      row.transactionType,
    ),
    num: row.transactionNumber || row.referenceNumber || '',
    name: row.contactName ?? '',
    memo: row.note ?? '',
    account: accountName(accounts, row.accountId),
    split: splitLabel(
      row,
      transactionLines.get(txnKey(row.referenceType, row.referenceId)),
      accounts,
    ),
    amount: milliToNumber(amount),
    balance: milliToNumber(balance),
  });

  const amountOf = (row: LedgerRow) =>
    normalAmount(
      row.debit,
      row.credit,
      accounts.get(row.accountId)?.normal ?? 'debit',
    );

  const groupRows = (list: LedgerRow[], opening: Milli) => {
    let balance = opening;
    return list.map((row): ReportRow => {
      const amount = amountOf(row);
      balance += amount;
      return {
        id: `line_${row.id}`,
        rowType: 'data',
        cells: lineCells(row, amount, balance),
        link: {
          referenceType: row.referenceType,
          referenceId: row.referenceId,
        },
      };
    });
  };

  let grand = ZERO;
  const out: ReportRow[] = [];

  if (input.groupBy === 'none') {
    const children = groupRows(rows, ZERO);
    grand = sumMilli(rows.map(amountOf));
    out.push(...children);
  } else {
    const groups = new Map<
      string,
      { label: string; sortKey: string; rows: LedgerRow[]; accountId?: number }
    >();
    const openingIds =
      input.groupBy === 'account' ? [...(input.openings?.keys() ?? [])] : [];
    openingIds.forEach((id) => {
      const a = accounts.get(id);
      groups.set(`account_${id}`, {
        label: accountName(accounts, id),
        sortKey: `${a?.code ?? ''}|${accountName(accounts, id)}`,
        rows: [],
        accountId: id,
      });
    });
    rows.forEach((row) => {
      let key: string;
      let label: string;
      let sortKey: string;
      if (input.groupBy === 'account') {
        key = `account_${row.accountId}`;
        label = accountName(accounts, row.accountId);
        sortKey = `${accounts.get(row.accountId)?.code ?? ''}|${label}`;
      } else {
        key = row.contactId ? `contact_${row.contactId}` : 'not_specified';
        label = row.contactName ?? 'Not specified';
        sortKey = row.contactId ? `0|${label}` : '1|';
      }
      const g = groups.get(key) ?? {
        label,
        sortKey,
        rows: [],
        accountId: input.groupBy === 'account' ? row.accountId : undefined,
      };
      g.rows.push(row);
      groups.set(key, g);
    });
    [...groups.entries()]
      .sort(([, a], [, b]) => a.sortKey.localeCompare(b.sortKey))
      .forEach(([key, g]) => {
        const opening =
          g.accountId !== undefined
            ? (input.openings?.get(g.accountId) ?? ZERO)
            : ZERO;
        const children: ReportRow[] = [];
        if (input.openings && g.accountId !== undefined) {
          children.push({
            id: `${key}_opening`,
            rowType: 'data',
            cells: {
              date: '',
              transaction_type: '',
              num: '',
              name: '',
              memo: 'Beginning Balance',
              account: '',
              split: '',
              amount: null,
              balance: milliToNumber(opening),
            },
          });
        }
        children.push(...groupRows(g.rows, opening));
        const total = opening + sumMilli(g.rows.map(amountOf));
        grand += total;
        children.push({
          id: `${key}_total`,
          rowType: 'total',
          cells: {
            date: `Total for ${g.label}`,
            amount: milliToNumber(total),
            balance: null,
          },
        });
        out.push({
          id: key,
          rowType: 'section',
          cells: { date: g.label },
          children,
        });
      });
  }
  out.push({
    id: 'grand_total',
    rowType: 'grand_total',
    cells: { date: 'TOTAL', amount: milliToNumber(grand), balance: null },
  });
  return {
    columns: LINE_COLUMNS,
    rows: out,
    total: grand,
    truncated,
    totalLines,
    shownLines: rows.length,
  };
};

const TXN_COLUMNS: ReportColumn[] = LINE_COLUMNS.filter(
  (c) => c.key !== 'balance',
);

const transactionsLayout = (
  rows: LedgerRow[],
  input: TransactionReportInput,
): { columns: ReportColumn[]; rows: ReportRow[]; total: Milli } => {
  const seen = new Map<string, LedgerRow>();
  rows.forEach((row) => {
    const key = txnKey(row.referenceType, row.referenceId);
    if (!seen.has(key)) seen.set(key, row);
  });
  const txnRow = (
    key: string,
    row: LedgerRow,
  ): { row: ReportRow; amount: Milli } => {
    const lines = input.transactionLines.get(key) ?? [];
    const s = summariseTransaction(lines, input.accounts);
    return {
      amount: s.amount,
      row: {
        id: `txn_${key.replace(':', '_')}`,
        rowType: 'data',
        cells: {
          date: row.date,
          transaction_type: transactionTypeLabel(
            row.referenceType,
            row.transactionType,
          ),
          num: row.transactionNumber || row.referenceNumber || '',
          name: row.contactName ?? '',
          memo: row.note ?? '',
          account: s.account,
          split: s.split,
          amount: milliToNumber(s.amount),
        },
        link: {
          referenceType: row.referenceType,
          referenceId: row.referenceId,
        },
      },
    };
  };
  const out: ReportRow[] = [];
  let grand = ZERO;
  if (input.groupBy === 'contact') {
    const groups = new Map<
      string,
      { label: string; sortKey: string; items: Array<[string, LedgerRow]> }
    >();
    seen.forEach((row, key) => {
      const gk = row.contactId ? `contact_${row.contactId}` : 'not_specified';
      const label = row.contactName ?? 'Not specified';
      const g = groups.get(gk) ?? {
        label,
        sortKey: row.contactId ? `0|${label}` : '1|',
        items: [],
      };
      g.items.push([key, row]);
      groups.set(gk, g);
    });
    [...groups.entries()]
      .sort(([, a], [, b]) => a.sortKey.localeCompare(b.sortKey))
      .forEach(([gk, g]) => {
        const built = g.items.map(([k, r]) => txnRow(k, r));
        const total = sumMilli(built.map((b) => b.amount));
        grand += total;
        out.push({
          id: gk,
          rowType: 'section',
          cells: { date: g.label },
          children: [
            ...built.map((b) => b.row),
            {
              id: `${gk}_total`,
              rowType: 'total',
              cells: {
                date: `Total for ${g.label}`,
                amount: milliToNumber(total),
              },
            },
          ],
        });
      });
  } else {
    seen.forEach((row, key) => {
      const b = txnRow(key, row);
      grand += b.amount;
      out.push(b.row);
    });
  }
  out.push({
    id: 'grand_total',
    rowType: 'grand_total',
    cells: { date: 'TOTAL', amount: milliToNumber(grand) },
  });
  return { columns: TXN_COLUMNS, rows: out, total: grand };
};
