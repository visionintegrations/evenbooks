/**
 * M8-FX slice 4: a "Foreign balance" column on the A/R and A/P Aging Summary (design/m8-fx-multi-currency.md,
 * "Slice 4 web"). Pure.
 *
 * The engine's aging summary is in home currency and its contact rows carry no id, so the column is built here: per
 * foreign contact (matched by display name, which is what the row shows), the sum of the open foreign balance of its
 * delivered invoices (open bills) dated on or before the as-of date, the same documents the engine ages. Home
 * contacts and total rows stay blank. Multi-currency off or no foreign contact: the table is returned untouched.
 */
import type { FxSettings } from '@/data/types';
import { isForeign } from '@/features/currencies/doc-fx';
import { formatMoney, type Cents } from '@/lib/money';
import type { ReportRow, ReportTable } from './report-model';

export interface AgingDoc {
  contactId: string;
  date: string;
  /** Open balance in the document currency (cents). */
  open: Cents;
  /** Posted (delivered invoice, open bill). */
  posted: boolean;
  /** The document's currency, if the engine sent it. */
  currency?: string;
}

export interface AgingContact {
  id: string;
  displayName: string;
  currency?: string | null;
}

export const FOREIGN_BALANCE_KEY = 'foreignBalance';

/** Contact id → its foreign open balance as of `asOf` (foreign contacts with something open only). */
export function foreignBalances(
  docs: readonly AgingDoc[],
  contacts: readonly AgingContact[],
  asOf: string,
  fx: FxSettings | null | undefined,
): Map<string, { currency: string; amount: Cents }> {
  const currencyOf = new Map(contacts.map((c) => [c.id, c.currency ?? '']));
  const out = new Map<string, { currency: string; amount: Cents }>();
  for (const d of docs) {
    if (!d.posted || d.open === 0 || (asOf && d.date > asOf)) continue;
    const currency = (d.currency || currencyOf.get(d.contactId) || '').toUpperCase();
    if (!isForeign(fx, currency)) continue;
    const prev = out.get(d.contactId);
    // A contact's documents share its currency; a stray one in another currency is never added to it.
    if (prev && prev.currency !== currency) continue;
    out.set(d.contactId, { currency, amount: (prev?.amount ?? 0) + d.open });
  }
  return out;
}

/** The aging table with a "Foreign balance" column, or the same table when there is nothing foreign to show. */
export function withForeignBalanceColumn(
  table: ReportTable,
  contacts: readonly AgingContact[],
  balances: ReadonlyMap<string, { currency: string; amount: Cents }>,
): ReportTable {
  if (!balances.size) return table;
  const nameKey = table.columns[0]?.key;
  if (!nameKey) return table;
  const byName = new Map<string, string>();
  for (const c of contacts) {
    const b = balances.get(c.id);
    if (b) byName.set(c.displayName.trim(), `${formatMoney(b.amount)} ${b.currency}`);
  }
  const mapRow = (r: ReportRow): ReportRow => ({
    ...r,
    cells: {
      ...r.cells,
      [FOREIGN_BALANCE_KEY]:
        r.kind === 'data' ? (byName.get(String(r.cells[nameKey] ?? '').trim()) ?? '') : '',
    },
    ...(r.children ? { children: r.children.map(mapRow) } : {}),
  });
  return {
    ...table,
    columns: [...table.columns, { key: FOREIGN_BALANCE_KEY, label: 'Foreign balance', type: 'text' }],
    rows: table.rows.map(mapRow),
  };
}
