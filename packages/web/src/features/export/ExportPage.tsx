import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { useIsSampleData } from '@/data/use-sample-data';
import type { ExportFormat } from '@/data/lists/types';
import { errorMessage } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import {
  canExport,
  downloadExport,
  EXPORT_LISTS,
  EXPORT_TRANSACTIONS,
  type ExportTarget,
} from './export-model';

export const SAMPLE_EXPORT_NOTE = 'Exports read your company file; sample data has none.';

/** Downloads one list from the engine; `busy` while the file is built. */
export function useExport() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (t: ExportTarget, format: ExportFormat) => {
    setBusy(`${t.resource}:${format}`);
    try {
      await downloadExport(t, format);
    } catch (err) {
      toast(`${t.label} export failed: ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

/** Gear → Export data (G21): CSV and Excel downloads of every list and transaction type the engine exports. */
export function ExportPage() {
  const sample = useIsSampleData();
  return (
    <div className="mx-auto max-w-3xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Export data</h1>
      <p className="mt-1 text-sm text-muted">
        Download a copy of your lists and transactions as a CSV file or an Excel workbook. Each report has its
        own export button on the report itself.
      </p>
      {sample ? <p className="mt-3 text-sm text-muted">{SAMPLE_EXPORT_NOTE}</p> : null}
      <ExportTable title="Lists" targets={EXPORT_LISTS} sample={sample} />
      <ExportTable title="Transactions" targets={EXPORT_TRANSACTIONS} sample={sample} />
    </div>
  );
}

function ExportTable({
  title,
  targets,
  sample,
}: {
  title: string;
  targets: ExportTarget[];
  sample: boolean;
}) {
  const can = useCan();
  const { busy, run } = useExport();
  return (
    <section className="mt-6" aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-surface">
        {targets.map((t) => {
          const allowed = canExport(can, t);
          const disabled = sample || !allowed || busy !== null;
          return (
            <li
              key={t.resource}
              className="flex items-center gap-3 px-4 py-2.5"
              data-testid={`export-${t.resource}`}
            >
              <span className="flex-1 text-sm">
                {t.label}
                {!allowed && !sample ? (
                  <span className="ml-2 text-xs text-subtle">Your role can’t view this list.</span>
                ) : null}
              </span>
              {(['csv', 'xlsx'] as const).map((f) => (
                <Button
                  key={f}
                  size="sm"
                  disabled={disabled}
                  aria-label={`Export ${t.label} as ${f === 'csv' ? 'CSV' : 'Excel'}`}
                  onClick={() => void run(t, f)}
                >
                  <Download />
                  {busy === `${t.resource}:${f}` ? 'Exporting…' : f === 'csv' ? 'CSV' : 'Excel'}
                </Button>
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
