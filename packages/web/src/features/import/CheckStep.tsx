import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { canCommit, issuesCsv, missingColumns, summarise } from './import-logic';
import { ColumnMapTable } from './ColumnMapTable';
import { PreviewTable, type PreviewFilter } from './PreviewTable';
import type { ImportStep, QboPlan } from './types';
import { AppName } from '@/components/brand/AppName';

export interface CheckStepProps {
  step: ImportStep;
  plan: QboPlan;
  skipInvalid: boolean;
  onSkipChange: (skip: boolean) => void;
  onBack: () => void;
  onImport: () => void;
  pending: boolean;
  /** null when the role may import; otherwise why the Import button is hidden. */
  importBlockedReason: string | null;
  /** A note shown above the summary (e.g. rows changed since the check). */
  notice: string | null;
  error: string | null;
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: 'danger' | 'warning' }) {
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd
        className={
          tone === 'danger' && value
            ? 'text-xl font-semibold text-danger'
            : tone === 'warning' && value
              ? 'text-xl font-semibold text-warning'
              : 'text-xl font-semibold'
        }
      >
        {value}
      </dd>
    </div>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Step 2: what the file contains and what importing it will do, row by row. */
export function CheckStep({
  step,
  plan,
  skipInvalid,
  onSkipChange,
  onBack,
  onImport,
  pending,
  importBlockedReason,
  notice,
  error,
}: CheckStepProps) {
  const [filter, setFilter] = useState<PreviewFilter>('all');
  const s = summarise(plan);
  const missing = missingColumns(plan);
  const allowed = canCommit(plan, skipInvalid);
  const hasIssues = s.errors > 0 || s.warnings > 0;

  return (
    <div className="space-y-5">
      {notice ? (
        <div role="status" className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
          {notice}
        </div>
      ) : null}

      <section aria-labelledby="import-summary-heading">
        <h2 id="import-summary-heading" className="text-sm font-semibold">
          What's in the file
        </h2>
        <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <Tile label="Rows found" value={s.found} />
          <Tile label="Ready to import" value={s.ready} />
          <Tile label="With errors" value={s.errors} tone="danger" />
          <Tile label="With warnings" value={s.warnings} tone="warning" />
          <Tile label="New" value={s.create} />
          <Tile label="Update" value={s.update} />
          <Tile label="Link existing" value={s.match} />
        </dl>
        <p className="mt-2 text-xs text-muted">
          “Update” changes a record imported before from this source; “Link existing” connects a record that
          is already in <AppName /> with the same name, without changing it.
        </p>
      </section>

      <section aria-labelledby="import-columns-heading">
        <h2 id="import-columns-heading" className="text-sm font-semibold">
          Columns
        </h2>
        <div className="mt-2">
          <ColumnMapTable step={step} columns={plan.columns} />
        </div>
        {missing.length ? (
          <div className="mt-2">
            <FormAlert>
              <p>
                This file has no {missing.map((f) => f.label).join(', ')} column, so it can't be imported.
                Check you exported the {step.exportHint}.
              </p>
            </FormAlert>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="import-rows-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="import-rows-heading" className="text-sm font-semibold">
            Rows
          </h2>
          {hasIssues ? (
            <Button size="sm" onClick={() => download(`${step.resource}-import-issues.csv`, issuesCsv(plan))}>
              <Download aria-hidden />
              Download issues (CSV)
            </Button>
          ) : null}
        </div>
        <Tabs value={filter} onValueChange={(v) => setFilter(v as PreviewFilter)} className="mt-2">
          <TabsList aria-label="Show rows">
            <TabsTrigger value="all">All ({s.found})</TabsTrigger>
            <TabsTrigger value="errors">Errors ({s.errors})</TabsTrigger>
            <TabsTrigger value="warnings">Warnings ({s.warnings})</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="mt-2">
          <PreviewTable step={step} rows={plan.rows} filter={filter} />
        </div>
      </section>

      {error ? (
        <FormAlert>
          <p>{error}</p>
        </FormAlert>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button onClick={onBack} disabled={pending}>
          Back
        </Button>
        {importBlockedReason ? (
          <p className="text-sm text-muted">{importBlockedReason}</p>
        ) : (
          <>
            {s.errors > 0 && s.ready > 0 ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="import-skip-invalid"
                  checked={skipInvalid}
                  onCheckedChange={(v) => onSkipChange(v === true)}
                />
                <Label htmlFor="import-skip-invalid" className="mb-0">
                  Skip rows with errors
                </Label>
              </div>
            ) : null}
            <Button variant="primary" onClick={onImport} disabled={!allowed || pending}>
              {pending
                ? 'Importing…'
                : step.transactions
                  ? `Import ${s.ready} ${s.ready === 1 ? 'transaction' : 'transactions'}`
                  : `Import ${s.ready} ${s.ready === 1 ? 'row' : 'rows'}`}
            </Button>
            {!allowed && s.errors > 0 && s.ready > 0 && !missing.length ? (
              <p className="text-sm text-muted">Fix the rows with errors, or skip them, to import.</p>
            ) : null}
            {s.ready === 0 ? <p className="text-sm text-muted">No rows are ready to import.</p> : null}
          </>
        )}
      </div>
    </div>
  );
}
