import { Milli, ZERO, milliToNumber, normalAmount } from './money';
import {
  AccountInfo,
  ContactKind,
  DrillBase,
  LedgerRow,
  ReportColumn,
  ReportRow,
  drillBase,
} from './report.types';

/** Contact id 0 in a drill query means "no contact of this kind". */
export const NOT_SPECIFIED_CONTACT = 0;

export const contactColumnKey = (row: LedgerRow, kind: ContactKind) =>
  row.contactId && row.contactKind === kind
    ? `contact_${row.contactId}`
    : 'not_specified';

/** Keeps rows matching a contact filter where 0 = not specified. */
export const matchesContactFilter = (
  row: LedgerRow,
  contactIds: number[] | undefined,
  kind: ContactKind | undefined,
): boolean => {
  if (kind && !contactIds?.length) {
    return row.contactKind === kind;
  }
  if (!contactIds?.length) return true;
  const ofKind = !kind || row.contactKind === kind;
  if (row.contactId && ofKind && contactIds.includes(row.contactId)) {
    return true;
  }
  return (
    contactIds.includes(NOT_SPECIFIED_CONTACT) && (!row.contactId || !ofKind)
  );
};

/**
 * Sales by Customer / Expenses by Vendor summary: one row per contact of the
 * kind, plus Not specified, so the total equals the P&L section(s).
 */
export const buildContactSummary = (
  rows: LedgerRow[],
  accounts: Map<number, AccountInfo>,
  kind: ContactKind,
  opts: { drill?: DrillBase; accountIds?: number[]; label: string },
): { columns: ReportColumn[]; rows: ReportRow[]; total: Milli } => {
  const sums = new Map<string, { name: string; id: number; total: Milli }>();
  rows.forEach((row) => {
    const account = accounts.get(row.accountId);
    if (!account) return;
    const key = contactColumnKey(row, kind);
    const entry = sums.get(key) ?? {
      name: key === 'not_specified' ? 'Not specified' : (row.contactName ?? ''),
      id: key === 'not_specified' ? NOT_SPECIFIED_CONTACT : row.contactId!,
      total: ZERO,
    };
    entry.total += normalAmount(row.debit, row.credit, account.normal);
    sums.set(key, entry);
  });
  let total = ZERO;
  const out: ReportRow[] = [...sums.entries()]
    .sort(([ka, a], [kb, b]) =>
      ka === 'not_specified'
        ? 1
        : kb === 'not_specified'
          ? -1
          : a.name.localeCompare(b.name),
    )
    .map(([key, entry]) => {
      total += entry.total;
      return {
        id: key,
        rowType: 'data' as const,
        cells: { name: entry.name, total: milliToNumber(entry.total) },
        drill: opts.drill
          ? {
              total: {
                ...drillBase(opts.drill),
                ...(opts.accountIds ? { accountIds: opts.accountIds } : {}),
                contactIds: [entry.id],
                contactKind: kind,
              },
            }
          : undefined,
      };
    });
  out.push({
    id: 'grand_total',
    rowType: 'grand_total',
    cells: { name: 'TOTAL', total: milliToNumber(total) },
  });
  return {
    columns: [
      { key: 'name', label: opts.label, type: 'text' },
      { key: 'total', label: 'Total', type: 'money' },
    ],
    rows: out,
    total,
  };
};
