import { DEFAULT_APP_NAME } from '../AppName/AppName.service';
/**
 * Evenbooks M7.4e: the HTML body of a scheduled report email. All user text (subject, note, report name,
 * report cells) is escaped; the body never carries links or remote images.
 */
export const escapeHtml = (s: unknown): string =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );

interface TableLike {
  columns?: { key?: string; label?: string; children?: unknown[] }[];
  rows?: TableRowLike[];
}
interface TableRowLike {
  cells?: { value?: unknown }[];
  children?: TableRowLike[];
}

const MAX_BODY_ROWS = 500;

/** Flattens nested report rows (depth-first) with an indent level. */
function flatten(
  rows: TableRowLike[] = [],
  depth = 0,
  out: [TableRowLike, number][] = [],
) {
  for (const row of rows) {
    if (out.length >= MAX_BODY_ROWS) break;
    out.push([row, depth]);
    if (Array.isArray(row.children)) flatten(row.children, depth + 1, out);
  }
  return out;
}

export function tableToHtml(table: TableLike | undefined | null): string {
  if (!table || !Array.isArray(table.rows)) return '';
  const head = (table.columns ?? [])
    .map(
      (c) =>
        `<th style="text-align:left;padding:4px 8px">${escapeHtml(c.label)}</th>`,
    )
    .join('');
  const body = flatten(table.rows)
    .map(([row, depth]) => {
      const cells = (row.cells ?? [])
        .map(
          (c, i) =>
            `<td style="padding:2px 8px${i === 0 ? `;padding-left:${8 + depth * 12}px` : ''}">${escapeHtml(c?.value)}</td>`,
        )
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table style="border-collapse:collapse;font-size:13px">${head ? `<thead><tr>${head}</tr></thead>` : ''}<tbody>${body}</tbody></table>`;
}

export interface BodyInput {
  reportName: string;
  periodLabel: string;
  note?: string | null;
  attachmentNames: string[];
  tableHtml?: string;
  /** The program's display name; the default when missing. */
  appName?: string;
}

export function emailHtml(input: BodyInput): string {
  const note = input.note
    ? `<p>${escapeHtml(input.note).replace(/\r?\n/g, '<br>')}</p>`
    : '';
  const files = input.attachmentNames.length
    ? `<p>Attached: ${input.attachmentNames.map(escapeHtml).join(', ')}</p>`
    : '';
  return [
    '<div style="font-family:Arial,sans-serif;font-size:14px">',
    note,
    `<p><strong>${escapeHtml(input.reportName)}</strong><br>${escapeHtml(input.periodLabel)}</p>`,
    input.tableHtml ?? '',
    files,
    `<p style="color:#666;font-size:12px">This report was sent on a schedule from ${escapeHtml(input.appName ?? DEFAULT_APP_NAME)}.</p>`,
    '</div>',
  ].join('');
}
