/**
 * Evenbooks M3: CSV export of a tie-out result, safe against spreadsheet formula injection.
 */
import { TieOutResult } from './TieOut.types';

/** Any text cell starting with = + - @ tab or CR is prefixed with ' so spreadsheets show it as text. */
export function csvText(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Amounts are emitted as plain numbers (our own decimal strings), never escaped as text. */
const csvAmount = (value: string | undefined | null) =>
  value && /^-?\d+\.\d{2}$/.test(value) ? value : '';

export function resultToCsv(
  result: TieOutResult,
  appName = 'Evenbooks',
): string {
  const cols = result.columns;
  const header = [
    'Section',
    'QuickBooks line',
    `${appName} account or contact`,
    'Match rule',
    'Status',
    ...cols.map((c) => `QuickBooks ${c}`),
    ...cols.map((c) => `${appName} ${c}`),
    ...cols.map((c) => `Difference ${c}`),
  ];
  const rows: string[][] = [header.map((h) => csvText(h))];
  for (const l of [...result.lines, ...result.unmatched_qbo]) {
    rows.push([
      csvText(l.section),
      csvText(l.qbo_label),
      csvText(l.evenbooks_label ?? ''),
      csvText(l.match_rule ?? ''),
      csvText(l.status),
      ...cols.map((_, i) => csvAmount(l.qbo[i])),
      ...cols.map((_, i) => csvAmount(l.evenbooks[i])),
      ...cols.map((_, i) => csvAmount(l.diff[i])),
    ]);
  }
  for (const u of result.unmatched_evenbooks) {
    rows.push([
      '',
      '',
      csvText(u.label),
      '',
      'unmatched',
      ...cols.map(() => ''),
      ...cols.map((_, i) => csvAmount(u.evenbooks[i])),
      ...cols.map(() => ''),
    ]);
  }
  for (const t of result.totals) {
    rows.push([
      'Totals',
      csvText(t.label),
      '',
      '',
      csvText(t.status),
      ...cols.map((_, i) => csvAmount(t.qbo?.[i])),
      ...cols.map((_, i) => csvAmount(t.evenbooks[i])),
      ...cols.map((_, i) => csvAmount(t.diff?.[i])),
    ]);
  }
  return rows.map((r) => r.join(',')).join('\r\n') + '\r\n';
}
