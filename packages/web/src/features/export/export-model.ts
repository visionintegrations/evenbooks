/**
 * List export (G21, design/m8-p9-small-items.md section 3): which lists can be exported, the role check per list
 * and the download file name. The engine builds the file (`GET /api/export?resource=`).
 */
import type { ExportFormat } from '@/data/lists/types';
import { listsDs } from '@/data/lists/source';
import type { Can } from '@/lib/permissions';
import { todayIso } from '@/lib/dates';
import { EXPORT_LISTS, EXPORT_TRANSACTIONS, type ExportTarget } from './export-targets';

export { EXPORT_LISTS, EXPORT_TRANSACTIONS, type ExportTarget } from './export-targets';

export const exportTarget = (resource: string): ExportTarget => {
  const t = [...EXPORT_LISTS, ...EXPORT_TRANSACTIONS].find((x) => x.resource === resource);
  if (!t) throw new Error(`Unknown export resource ${resource}`);
  return t;
};

export const canExport = (can: Can, t: ExportTarget) => can(t.subject, 'View');

export const exportFileName = (t: ExportTarget, format: ExportFormat, now: Date = new Date()) =>
  `${t.file}-${todayIso(now)}.${format}`;

/** Asks the engine for the file and saves it. */
export async function downloadExport(t: ExportTarget, format: ExportFormat): Promise<void> {
  const blob = await listsDs().exportList(t.resource, format);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFileName(t, format);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
