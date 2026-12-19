import { useAppName } from '@/lib/app-name';
import { useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileUp, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { cn } from '@/lib/cn';
import { uploadProblems, type UploadDraft } from './import-logic';
import type { ImportStep } from './types';

export interface UploadStepProps {
  step: ImportStep;
  draft: UploadDraft;
  onChange: (patch: Partial<UploadDraft>) => void;
  onSubmit: () => void;
  pending: boolean;
  /** File-level error from the last check, in our words. */
  error: string | null;
}

/** Step 1: choose the export, the conversion date and (advanced) the import source, then check the file. */
export function UploadStep({ step, draft, onChange, onSubmit, pending, error }: UploadStepProps) {
  const appName = useAppName();
  const [showProblems, setShowProblems] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [advanced, setAdvanced] = useState(draft.source.trim() !== '' && draft.source !== 'qbo-csv');
  const fileInput = useRef<HTMLInputElement>(null);
  const problems = uploadProblems(step, draft);

  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setShowProblems(true);
        if (!problems.length) onSubmit();
      }}
    >
      <fieldset>
        <legend className="text-sm font-semibold">File</legend>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            onChange({ file: e.dataTransfer.files?.[0] ?? null });
          }}
          className={cn(
            'mt-2 flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-8 text-center',
            dragging ? 'border-primary bg-primary-soft' : 'border-border-strong bg-surface',
          )}
        >
          <FileUp className="size-6 text-muted" aria-hidden />
          {draft.file ? (
            <p className="text-sm">
              <span className="font-medium">{draft.file.name}</span>{' '}
              <span className="text-muted">({Math.max(1, Math.ceil(draft.file.size / 1024))} KB)</span>
            </p>
          ) : (
            <p className="text-sm text-muted">Drop a .csv, .xlsx or .xls file here (up to 10 MB), or</p>
          )}
          <Button type="button" size="sm" onClick={() => fileInput.current?.click()}>
            {draft.file ? 'Choose a different file' : 'Choose file'}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            aria-label={`${step.title} file`}
            className="sr-only"
            onChange={(e) => {
              onChange({ file: e.target.files?.[0] ?? null });
              e.target.value = '';
            }}
          />
        </div>
        <p className="mt-2 flex max-w-3xl items-start gap-2 text-xs text-muted">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            Use the <span className="font-medium text-fg">{step.exportHint}</span> exported from QuickBooks
            Online. Report title rows, blank lines and total rows are skipped, and columns are matched by
            their headings.
            {step.transactions
              ? ' One row per line: rows with the same number make one transaction, and a row with no number or date continues the one above.'
              : null}
          </span>
        </p>
      </fieldset>

      {step.transactions || step.plainList ? null : (
        <div>
          <Label htmlFor="import-conversion-date">
            Conversion date{step.conversionDateRequired ? '' : ' (optional)'}
          </Label>
          <Input
            id="import-conversion-date"
            type="date"
            value={draft.conversionDate}
            required={step.conversionDateRequired}
            aria-describedby="import-conversion-date-help"
            onChange={(e) => onChange({ conversionDate: e.target.value })}
            className="w-44"
          />
          <p id="import-conversion-date-help" className="mt-1 text-xs text-muted">
            {step.conversionDateRequired
              ? `The day your books in ${appName} start. Open items must be dated on or before it.`
              : `The day your books in ${appName} start. Not needed for lists.`}
          </p>
        </div>
      )}

      <div>
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls="import-advanced"
          onClick={() => setAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          {advanced ? (
            <ChevronDown className="size-4" aria-hidden />
          ) : (
            <ChevronRight className="size-4" aria-hidden />
          )}
          Advanced
        </button>
        {advanced ? (
          <div id="import-advanced" className="mt-2">
            <Label htmlFor="import-source">Import source</Label>
            <Input
              id="import-source"
              value={draft.source}
              placeholder="qbo-csv"
              aria-describedby="import-source-help"
              onChange={(e) => onChange({ source: e.target.value })}
              className="w-64"
            />
            <p id="import-source-help" className="mt-1 max-w-xl text-xs text-muted">
              Imported records are linked to their QuickBooks names under this source, which is how a re-run
              finds them again. Keep the default unless you are importing a second QuickBooks company.
            </p>
          </div>
        ) : null}
      </div>

      {showProblems && problems.length ? (
        <FormAlert>
          <ul className="list-disc pl-4">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </FormAlert>
      ) : null}
      {error ? (
        <FormAlert>
          <p>{error}</p>
        </FormAlert>
      ) : null}

      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Checking…' : 'Check file'}
      </Button>
    </form>
  );
}
