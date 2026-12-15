/**
 * One row model for every report the viewer renders: engine financial statements (read with
 * `accept: application/json+table`) and the Evenbooks reports under `/api/ob/reports/*`.
 */

export type CellValue = string | number | null;

export interface ReportColumn {
  key: string;
  label: string;
  /** `money` values are numbers in currency units (2 decimals) or engine-formatted strings. */
  type: 'text' | 'date' | 'money' | 'number';
  /** Column group (two-level header), e.g. a period of Budget vs. Actuals. */
  group?: string;
}

/** Query of the transaction detail report that lists the lines behind a cell. */
export type DrillQuery = Record<string, string | number | boolean | Array<string | number>>;

export interface ReportRow {
  id: string;
  kind: 'section' | 'data' | 'total' | 'grand_total';
  cells: Record<string, CellValue>;
  drill?: Record<string, DrillQuery>;
  link?: { referenceType: string; referenceId: string };
  children?: ReportRow[];
  /** Column key → a short explanation of that cell (shown as its tooltip and read by screen readers). */
  hints?: Record<string, string>;
}

export interface ReportTable {
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  notice?: string;
  /** Set when the engine cut a long report: lines shown and lines found. */
  truncated?: { shown: number; total: number };
  /** Sample data (demo sessions) or not backed by the engine. */
  sample?: boolean;
}

const camelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const KIND: Record<string, ReportRow['kind']> = {
  section: 'section',
  data: 'data',
  total: 'total',
  grand_total: 'grand_total',
  grandTotal: 'grand_total',
};

interface ObRawRow {
  id: string | number;
  rowType?: string;
  cells?: Record<string, CellValue>;
  drill?: Record<string, DrillQuery>;
  link?: { referenceType: string; referenceId: number | string };
  children?: ObRawRow[];
}

export interface ObRawReport {
  title: string;
  columns: { key: string; label: string; type: ReportColumn['type']; group?: string | null }[];
  rows: ObRawRow[];
  notice?: string;
  truncated?: { shown: number; total: number };
}

/**
 * Maps an `/api/ob/reports/*` response that has been camelised (`lib/api/normalize.ts`): cell keys arrive
 * camelCase, so column keys are camelised the same way. Drill keys come back camelCase too.
 */
export function mapObReport(raw: ObRawReport): ReportTable {
  const columns: ReportColumn[] = raw.columns.map(({ group, ...c }) => ({
    ...c,
    key: camelKey(c.key),
    ...(group ? { group } : {}),
  }));
  const mapRow = (r: ObRawRow): ReportRow => {
    const drill = r.drill
      ? Object.fromEntries(Object.entries(r.drill).map(([k, v]) => [camelKey(k), v]))
      : undefined;
    return {
      id: String(r.id),
      kind: KIND[r.rowType ?? 'data'] ?? 'data',
      cells: r.cells ?? {},
      ...(drill ? { drill } : {}),
      ...(r.link
        ? { link: { referenceType: r.link.referenceType, referenceId: String(r.link.referenceId) } }
        : {}),
      ...(r.children?.length ? { children: r.children.map(mapRow) } : {}),
    };
  };
  return {
    title: raw.title,
    columns,
    rows: raw.rows.map(mapRow),
    ...(raw.notice ? { notice: raw.notice } : {}),
    ...(raw.truncated ? { truncated: raw.truncated } : {}),
  };
}

interface TableColumnRaw {
  key: string;
  label: string;
  children?: TableColumnRaw[];
}

interface TableRowRaw {
  id?: string | number;
  rowTypes?: string[];
  cells: { key?: string; value: string | number | null }[];
  children?: TableRowRaw[];
  meta?: Record<string, unknown>;
}

export interface EngineTableRaw {
  table: { columns: TableColumnRaw[]; rows: TableRowRaw[] };
}

/** Flattens nested columns into leaves with composed labels ("Total - Previous period"). */
function leafColumns(cols: TableColumnRaw[], parents: string[] = []): { key: string; label: string }[] {
  return cols.flatMap((c) => {
    const labels = [...parents, c.label].filter((l, i, a) => l && l !== a[i - 1]);
    return c.children?.length ? leafColumns(c.children, labels) : [{ key: c.key, label: labels.join(' - ') }];
  });
}

const TEXT_COLUMN_KEYS = new Set([
  'name',
  'account_name',
  'accountName',
  'date',
  'transaction_type',
  'transactionType',
  'reference_type',
  'referenceType',
  'transaction_number',
  'transactionNumber',
  'reference_number',
  'referenceNumber',
  'description',
  'note',
  'code',
  'account_code',
  'accountCode',
  'contact_name',
  'contactName',
  'item_name',
  'itemName',
  'customer_name',
  'customerName',
  'vendor_name',
  'vendorName',
]);

export interface EngineRowContext {
  /** Builds the drill-down for an account row (P&L, Balance Sheet, Trial Balance). */
  accountDrill?: (accountId: string) => Record<string, DrillQuery> | undefined;
}

/**
 * Maps the engine's `application/json+table` output. Cells are matched to columns by position (the engine emits
 * one cell per leaf column, in order); values are the engine-formatted strings.
 */
export function mapEngineTable(raw: EngineTableRaw, title: string, ctx: EngineRowContext = {}): ReportTable {
  const leaves = leafColumns(raw.table.columns);
  const columns: ReportColumn[] = leaves.map((c, i) => ({
    key: `c${i}`,
    label: c.label,
    type: i === 0 || TEXT_COLUMN_KEYS.has(c.key) ? 'text' : 'money',
  }));
  const mapRow = (r: TableRowRaw): ReportRow => {
    const types = (r.rowTypes ?? []).map((t) => t.toUpperCase());
    const cells: Record<string, CellValue> = {};
    columns.forEach((c, i) => {
      cells[c.key] = r.cells[i]?.value ?? null;
    });
    const kind: ReportRow['kind'] = types.includes('TOTAL')
      ? 'total'
      : r.children?.length
        ? 'section'
        : 'data';
    const isAccount = types.includes('ACCOUNT') && r.id !== undefined && /^\d+$/.test(String(r.id));
    const drill = isAccount && ctx.accountDrill ? ctx.accountDrill(String(r.id)) : undefined;
    const meta = r.meta as { referenceType?: string; referenceId?: number | string } | undefined;
    return {
      id: String(r.id ?? Math.random()),
      kind,
      cells,
      ...(drill && kind !== 'total' ? { drill } : {}),
      ...(meta?.referenceType && meta.referenceId !== undefined
        ? { link: { referenceType: meta.referenceType, referenceId: String(meta.referenceId) } }
        : {}),
      ...(r.children?.length ? { children: r.children.map(mapRow) } : {}),
    };
  };
  return { title, columns, rows: raw.table.rows.map(mapRow) };
}

/**
 * The upper header row when columns carry groups: consecutive columns with the same group share one cell
 * (`label` '' for ungrouped columns). Null when no column has a group (one header row).
 */
export function headerGroups(columns: ReportColumn[]): { label: string; span: number }[] | null {
  if (!columns.some((c) => c.group)) return null;
  const out: { label: string; span: number }[] = [];
  for (const c of columns) {
    const label = c.group ?? '';
    const last = out[out.length - 1];
    if (last && label && last.label === label) last.span += 1;
    else out.push({ label, span: 1 });
  }
  return out;
}

/** A column's one-line label: "<group> <label>" for grouped columns (CSV export). */
export const columnLabel = (c: ReportColumn): string => (c.group ? `${c.group} ${c.label}` : c.label);

/** Depth-first rows, with their depth (for CSV and printing). */
export function flattenRows(rows: ReportRow[], depth = 0): { row: ReportRow; depth: number }[] {
  return rows.flatMap((row) => [{ row, depth }, ...flattenRows(row.children ?? [], depth + 1)]);
}

/**
 * RFC 4180 field; guards spreadsheet formula injection: text starting with a tab or CR, or with =, +, -, @ after
 * any leading whitespace (spreadsheets trim it, and CSV export indents child rows), gets a leading apostrophe.
 */
export function csvField(value: CellValue): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (
    typeof value === 'string' &&
    /^[\t\r]|^\s*[=+\-@]/.test(text) &&
    !/^\s*-?\d[\d,]*(\.\d+)?$/.test(text)
  ) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The report as CSV: header lines, the column header, then every row indented by depth. */
export function toCsv(
  table: ReportTable,
  header: string[],
  format: (value: CellValue, col: ReportColumn) => string,
): string {
  const lines: string[] = header.map((h) => csvField(h));
  if (header.length) lines.push('');
  lines.push(table.columns.map((c) => csvField(columnLabel(c))).join(','));
  flattenRows(table.rows).forEach(({ row, depth }) => {
    lines.push(
      table.columns
        .map((c, i) => {
          const v = row.cells[c.key] ?? null;
          const text = v === null ? '' : c.type === 'money' || c.type === 'number' ? format(v, c) : String(v);
          return csvField(i === 0 && text ? `${'  '.repeat(depth)}${text}` : text);
        })
        .join(','),
    );
  });
  return lines.join('\r\n') + '\r\n';
}

/** Applies "Rows to show" to rows: hides data rows whose money cells are all zero/blank. */
export function filterRows(
  rows: ReportRow[],
  columns: ReportColumn[],
  mode: 'active' | 'all' | 'nonzero',
): ReportRow[] {
  if (mode === 'all') return rows;
  const money = columns.filter((c) => c.type === 'money');
  const isZero = (r: ReportRow) =>
    money.every((c) => {
      const v = r.cells[c.key];
      if (v === null || v === undefined || v === '') return true;
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,()\s]/g, ''));
      return Number.isFinite(n) ? n === 0 : false;
    });
  return rows
    .map((r) => (r.children ? { ...r, children: filterRows(r.children, columns, mode) } : r))
    .filter((r) => r.kind !== 'data' || r.link || !isZero(r) || (r.children?.length ?? 0) > 0);
}
