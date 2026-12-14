import { Milli, ZERO, milliToNumber } from '../money';
import type {
  CellValue,
  ReportColumn,
  ReportResult,
  ReportRow,
} from '../report.types';
import type { RowValue } from './compile';
import {
  BUILDER_LIMITS,
  Catalogue,
  FieldDef,
  ReportSpec,
  SpecSort,
} from './spec';

/**
 * Evenbooks M7.4d: turns the builder's flat rows into the report row model
 * (sections with subtotals, a grand total, or a pivot). Money and numbers are
 * summed as bigint milli and rounded once per cell, so subtotals and totals
 * are exact sums of the lines.
 */

export interface BuilderRow {
  /** money/number fields hold bigint milli; text/date fields strings or null. */
  values: Record<string, RowValue>;
  link?: { referenceType: string; referenceId: number };
}

export class ReportTooLargeError extends Error {}

export const NOT_SPECIFIED = 'Not specified';

const isNumeric = (def: FieldDef) =>
  def.type === 'money' || def.type === 'number';

/** One cell value for output: money to 2 decimals, numbers to 3, text as is. */
export const outputValue = (def: FieldDef, value: RowValue): CellValue => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    return def.type === 'money' ? milliToNumber(value) : Number(value) / 1000;
  }
  return value;
};

const columnType = (def: FieldDef): ReportColumn['type'] =>
  def.type === 'boolean' ? 'text' : def.type;

const compareValues = (a: RowValue, b: RowValue): number => {
  if (a === b) return 0;
  if (a === null || a === undefined || a === '') return 1;
  if (b === null || b === undefined || b === '') return -1;
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'en', { sensitivity: 'base' });
};

/** Stable sort by the spec's sort keys (rows keep read order on ties). */
export const sortRows = (
  rows: BuilderRow[],
  sort: SpecSort[],
): BuilderRow[] => {
  if (!sort.length) return rows;
  return rows
    .map((row, i) => ({ row, i }))
    .sort((x, y) => {
      for (const s of sort) {
        const c = compareValues(x.row.values[s.field], y.row.values[s.field]);
        if (c !== 0) return s.direction === 'desc' ? -c : c;
      }
      return x.i - y.i;
    })
    .map((x) => x.row);
};

const groupLabel = (value: RowValue): string =>
  value === null || value === undefined || value === ''
    ? NOT_SPECIFIED
    : String(value);

const groupKeySafe = (label: string) =>
  label.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 40);

/** Groups rows by a field's label, ordered by value (Not specified last; desc when sorted so). */
const groupRows = (
  rows: BuilderRow[],
  field: string,
  sort: SpecSort[],
): Array<{ label: string; rows: BuilderRow[] }> => {
  const groups = new Map<string, { value: RowValue; rows: BuilderRow[] }>();
  rows.forEach((r) => {
    const label = groupLabel(r.values[field]);
    const g = groups.get(label) ?? { value: r.values[field] ?? null, rows: [] };
    g.rows.push(r);
    groups.set(label, g);
  });
  const desc = sort.find((s) => s.field === field)?.direction === 'desc';
  return [...groups.entries()]
    .sort(([, a], [, b]) => {
      const c = compareValues(a.value, b.value);
      return desc && a.value !== null && b.value !== null ? -c : c;
    })
    .map(([label, g]) => ({ label, rows: g.rows }));
};

const sumField = (rows: BuilderRow[], field: string): Milli =>
  rows.reduce((acc, r) => {
    const v = r.values[field];
    return typeof v === 'bigint' ? acc + v : acc;
  }, ZERO);

export interface BuildOptions {
  title: string;
  spec: ReportSpec;
  catalogue: Catalogue;
  query?: Record<string, unknown>;
  notice?: string;
}

const tabular = (rows: BuilderRow[], opts: BuildOptions): ReportResult => {
  const { spec, catalogue } = opts;
  const defs = spec.columns.map((k) => catalogue.get(k)!);
  const columns: ReportColumn[] = defs.map((d) => ({
    key: d.key,
    label: d.label,
    type: columnType(d),
  }));
  // Group and total labels (the grand total's TOTAL too) go in the first
  // column; add a label column when that one holds amounts.
  if (defs.length && isNumeric(defs[0])) {
    columns.unshift({ key: 'group', label: '', type: 'text' });
  }
  const labelKey = columns[0].key;
  const numeric = defs.filter(isNumeric);
  const totals = (
    list: BuilderRow[],
    label: string,
  ): Record<string, CellValue> => {
    const cells: Record<string, CellValue> = { [labelKey]: label };
    numeric.forEach((d) => {
      cells[d.key] = outputValue(d, sumField(list, d.key));
    });
    return cells;
  };
  const dataRow = (r: BuilderRow, i: number, prefix: string): ReportRow => {
    const cells: Record<string, CellValue> = {};
    defs.forEach((d) => {
      cells[d.key] = outputValue(d, r.values[d.key] ?? null);
    });
    return {
      id: `${prefix}r${i}`,
      rowType: 'data',
      cells,
      ...(r.link ? { link: r.link } : {}),
    };
  };

  const sorted = sortRows(rows, spec.sort);
  const level = (
    list: BuilderRow[],
    depth: number,
    prefix: string,
  ): ReportRow[] => {
    if (depth >= spec.groupBy.length) {
      return spec.detail ? list.map((r, i) => dataRow(r, i, prefix)) : [];
    }
    return groupRows(list, spec.groupBy[depth], spec.sort).map((g, gi) => {
      const id = `${prefix}g${gi}_${groupKeySafe(g.label)}`;
      return {
        id,
        rowType: 'section' as const,
        cells: { [labelKey]: g.label },
        children: [
          ...level(g.rows, depth + 1, `${id}_`),
          {
            id: `${id}_total`,
            rowType: 'total' as const,
            cells: totals(g.rows, `Total for ${g.label}`),
          },
        ],
      };
    });
  };
  const out = level(sorted, 0, '');
  const grand = totals(rows, 'TOTAL');
  out.push({ id: 'grand_total', rowType: 'grand_total', cells: grand });
  const totalsOut: Record<string, number> = {};
  numeric.forEach((d) => {
    totalsOut[d.key] = Number(grand[d.key] ?? 0);
  });
  return {
    title: opts.title,
    query: opts.query ?? {},
    columns,
    rows: out,
    totals: totalsOut,
    ...(opts.notice ? { notice: opts.notice } : {}),
  };
};

/** Pivot: one row per row-field value, one column per column-field value (at most 25), with totals. */
const pivotTable = (rows: BuilderRow[], opts: BuildOptions): ReportResult => {
  const { spec, catalogue } = opts;
  const p = spec.pivot!;
  const rowDef = catalogue.get(p.rowField)!;
  const colDef = catalogue.get(p.columnField)!;
  const measure = p.measure ? catalogue.get(p.measure)! : null;
  const colGroups = groupRows(rows, p.columnField, spec.sort);
  if (colGroups.length > BUILDER_LIMITS.MAX_PIVOT_COLUMNS) {
    throw new ReportTooLargeError(
      `${colDef.label} has ${colGroups.length} values; a pivot can show at most ${BUILDER_LIMITS.MAX_PIVOT_COLUMNS} columns.`,
    );
  }
  const colIndex = new Map(colGroups.map((g, i) => [g.label, i]));
  const valueOf = (list: BuilderRow[]): CellValue =>
    p.aggregate === 'count'
      ? list.length
      : outputValue(measure!, sumField(list, measure!.key));
  const valueType: ReportColumn['type'] =
    p.aggregate === 'count' ? 'number' : columnType(measure!);

  const columns: ReportColumn[] = [
    { key: 'row', label: rowDef.label, type: 'text' },
    ...colGroups.map((g, i) => ({
      key: `p_${i}`,
      label: g.label,
      type: valueType,
    })),
    { key: 'total', label: 'Total', type: valueType },
  ];
  const cellsFor = (
    list: BuilderRow[],
    label: string,
  ): Record<string, CellValue> => {
    // Bucket in place (one pass, O(n)).
    const byCol = new Map<number, BuilderRow[]>();
    list.forEach((r) => {
      const i = colIndex.get(groupLabel(r.values[p.columnField]))!;
      const bucket = byCol.get(i);
      if (bucket) bucket.push(r);
      else byCol.set(i, [r]);
    });
    const cells: Record<string, CellValue> = { row: label };
    colGroups.forEach((_, i) => {
      cells[`p_${i}`] = valueOf(byCol.get(i) ?? []);
    });
    cells.total = valueOf(list);
    return cells;
  };
  const out: ReportRow[] = groupRows(rows, p.rowField, spec.sort).map(
    (g, gi) => ({
      id: `pr${gi}_${groupKeySafe(g.label)}`,
      rowType: 'data',
      cells: cellsFor(g.rows, g.label),
    }),
  );
  const grand = cellsFor(rows, 'TOTAL');
  out.push({ id: 'grand_total', rowType: 'grand_total', cells: grand });
  return {
    title: opts.title,
    query: opts.query ?? {},
    columns,
    rows: out,
    totals: { total: Number(grand.total ?? 0) },
    ...(opts.notice ? { notice: opts.notice } : {}),
  };
};

export const buildReport = (
  rows: BuilderRow[],
  opts: BuildOptions,
): ReportResult =>
  opts.spec.pivot ? pivotTable(rows, opts) : tabular(rows, opts);

/**
 * Spreadsheet-safe text: a cell starting with = + - @ tab or CR gets a leading
 * quote so spreadsheet apps show it as text instead of running it as a formula
 * (same rule as the tie-out CSV, TieOut/csv.ts).
 */
export const sheetText = (text: string): string =>
  /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;

/**
 * The report as a flat TableSheet table (export): one row per output row,
 * indented labels. Numbers stay numbers; text is formula-escaped for
 * spreadsheets (CSV/XLSX) only, so a PDF shows the text as typed.
 */
export const toTableData = (
  report: ReportResult,
  opts: { escapeFormulas?: boolean } = {},
) => {
  const escape = opts.escapeFormulas === false ? (t: string) => t : sheetText;
  const columns = report.columns.map((c) => ({
    key: c.key,
    label: escape(c.label),
  }));
  const flat: Array<{
    cells: Array<{ key: string; value: string | number }>;
  }> = [];
  const walk = (rows: ReportRow[], depth: number) => {
    rows.forEach((r) => {
      flat.push({
        cells: report.columns.map((c, i) => {
          const v = r.cells[c.key];
          if (typeof v === 'number') return { key: c.key, value: v };
          const text = escape(v === null || v === undefined ? '' : String(v));
          return {
            key: c.key,
            value: i === 0 && depth ? `${'  '.repeat(depth)}${text}` : text,
          };
        }),
      });
      if (r.children) walk(r.children, depth + 1);
    });
  };
  walk(report.rows, 0);
  return { columns, rows: flat };
};
