import { AlertCircle, Check } from 'lucide-react';
import type { ImportStep } from './types';
import { AppName } from '@/components/brand/AppName';

/**
 * Which file heading each Evenbooks field was matched to (read-only: matching is by heading). A missing
 * required column is an error that blocks the import; optional fields without a column are left blank.
 */
export function ColumnMapTable({ step, columns }: { step: ImportStep; columns: Record<string, string> }) {
  const rows = step.fields.filter((f) => f.required || columns[f.field]);
  return (
    <table className="w-full max-w-2xl text-sm" aria-label="Column matching">
      <thead>
        <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
          <th className="py-1.5 pr-4 font-semibold">
            <AppName /> field
          </th>
          <th className="py-1.5 font-semibold">Column in your file</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((f) => {
          const header = columns[f.field];
          return (
            <tr key={f.field} className="border-b border-border last:border-0">
              <td className="py-1.5 pr-4">
                {f.label}
                {f.required ? <span className="text-muted"> (required)</span> : null}
              </td>
              <td className="py-1.5">
                {header ? (
                  <span className="inline-flex items-center gap-1">
                    <Check className="size-3.5 text-positive" aria-hidden />
                    {header}
                  </span>
                ) : f.fromGroupRows ? (
                  <span className="text-muted">Taken from the heading row above each group</span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-danger">
                    <AlertCircle className="size-3.5" aria-hidden />
                    Missing: add this column and check again
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
