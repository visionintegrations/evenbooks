import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, FileUp, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Badge, Card, CardHeader } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { tieOutApi, type TieOutBasis, type TieOutReport, type TieOutRun } from '@/data/engine/tieOut';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate, todayIso } from '@/lib/dates';
import { cn } from '@/lib/cn';
import {
  EXPORT_HINT,
  REPORTS,
  basisLabel,
  periodText,
  plStartsBeforeConversion,
  prefillDates,
  reportInfo,
  runErrorView,
  setupProblems,
  type RunErrorView,
  type SetupDates,
  localDay,
} from './tie-out-logic';
import { AppName } from '@/components/brand/AppName';

/** Shown in demo sessions: tie-out compares real books, so there is nothing to run on sample data. */
export function TieOutNeedsCompany() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Tie out to QuickBooks reports</h1>
      <div className="mt-6 rounded-md border border-border bg-surface px-6 py-10 text-center">
        <p className="font-medium">Sign in to a company to use this</p>
        <p className="mt-1 text-sm text-muted">
          Tie-out compares a report you exported from QuickBooks Online with the same report from your
          <AppName /> books. The sample company has no imported books to compare, so sign in with your own
          company to try it.
        </p>
      </div>
    </div>
  );
}

/** Tie-out set-up (`/tie-out`): pick a report, dates and basis, upload the export, then see the results. */
export function TieOutPage() {
  const sample = useIsSampleData();
  if (sample) return <TieOutNeedsCompany />;
  return <TieOutSetup />;
}

function TieOutSetup() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const context = useQuery(q.tieOutContext());
  const conversionDate = context.data?.conversionDate ?? null;

  const [report, setReport] = useState<TieOutReport>('trial-balance');
  const [basis, setBasis] = useState<TieOutBasis>('accrual');
  const [edited, setEdited] = useState<SetupDates | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [error, setError] = useState<RunErrorView | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const dates = edited ?? prefillDates(conversionDate, todayIso());
  const setDate = (k: keyof SetupDates, v: string) => setEdited({ ...dates, [k]: v });
  const info = reportInfo(report);
  const problems = setupProblems({ report, dates, file });
  const plWarning = info.range && plStartsBeforeConversion(dates.fromDate, conversionDate);

  const create = useMutation({
    mutationFn: (acceptDates: boolean) =>
      tieOutApi.createRun({
        file: file!,
        report,
        basis,
        asOf: dates.asOf,
        fromDate: dates.fromDate,
        toDate: dates.toDate,
        acceptDates,
      }),
    onSuccess: (run: TieOutRun) => {
      qc.setQueryData(q.tieOutRun(String(run.id)).queryKey, run);
      void qc.invalidateQueries({ queryKey: ['tie-out', 'runs'] });
      void navigate({ to: '/tie-out/$runId', params: { runId: String(run.id) } });
    },
    onError: (err) => setError(runErrorView(err)),
  });

  const submit = (acceptDates = false) => {
    setShowProblems(true);
    setError(null);
    if (problems.length || !file) return;
    create.mutate(acceptDates);
  };

  const pickFile = (f: File | undefined | null) => {
    setFile(f ?? null);
    setError(null);
  };

  return (
    <div className="mx-auto max-w-[1100px] px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Tie out to QuickBooks reports</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Check that your books in <AppName /> agree with QuickBooks Online after a move. Upload a report you
        exported from QuickBooks and we compare it line by line with the same <AppName /> report, to the cent.
        Nothing in your books changes.
      </p>

      <form
        className="mt-5 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
      >
        <fieldset>
          <legend className="text-sm font-semibold">1. Choose the report</legend>
          <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-5">
            {REPORTS.map((r) => (
              <button
                key={r.key}
                type="button"
                aria-pressed={report === r.key}
                onClick={() => setReport(r.key)}
                className={cn(
                  'rounded-md border bg-surface p-3 text-left hover:bg-surface-hover',
                  report === r.key ? 'border-primary ring-2 ring-primary/30' : 'border-border',
                )}
              >
                <span className="block text-sm font-semibold">{r.name}</span>
                <span className="mt-1 block text-xs text-muted">{r.blurb}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-sm font-semibold">2. Dates and accounting method</legend>
          {context.isPending ? <Loading label="Loading defaults…" className="p-2" /> : null}
          <div className="mt-2 flex flex-wrap items-end gap-4">
            {info.range ? (
              <>
                <div>
                  <Label htmlFor="tie-from">From</Label>
                  <Input
                    id="tie-from"
                    type="date"
                    value={dates.fromDate}
                    onChange={(e) => setDate('fromDate', e.target.value)}
                    className="w-44"
                  />
                </div>
                <div>
                  <Label htmlFor="tie-to">To</Label>
                  <Input
                    id="tie-to"
                    type="date"
                    value={dates.toDate}
                    onChange={(e) => setDate('toDate', e.target.value)}
                    className="w-44"
                  />
                </div>
              </>
            ) : (
              <div>
                <Label htmlFor="tie-asof">As of</Label>
                <Input
                  id="tie-asof"
                  type="date"
                  value={dates.asOf}
                  onChange={(e) => setDate('asOf', e.target.value)}
                  className="w-44"
                />
              </div>
            )}
            <div
              role="radiogroup"
              aria-label="Accounting method"
              className="inline-flex rounded-md border border-border-strong"
            >
              {(['accrual', 'cash'] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  role="radio"
                  aria-checked={basis === b}
                  onClick={() => setBasis(b)}
                  className={cn(
                    'h-8 px-3 text-sm first:rounded-l-md last:rounded-r-md',
                    basis === b ? 'bg-primary text-primary-fg' : 'bg-surface hover:bg-surface-hover',
                  )}
                >
                  {b === 'accrual' ? 'Accrual' : 'Cash'}
                </button>
              ))}
            </div>
          </div>
          {conversionDate ? (
            <p className="mt-2 text-xs text-muted">
              Dates start from your opening-balance date, {formatDate(conversionDate)}.
            </p>
          ) : null}
          {plWarning ? (
            <div
              role="note"
              className="mt-3 flex max-w-3xl items-start gap-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span>
                This period starts on or before your opening-balance date
                {conversionDate ? ` (${formatDate(conversionDate)})` : ''}. Opening balances bring in
                balance-sheet amounts only, not the income and expenses behind them, so a Profit and Loss
                comparison is only meaningful for a period that starts after that date.
              </span>
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend className="text-sm font-semibold">3. Upload the QuickBooks export</legend>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFile(e.dataTransfer.files?.[0]);
            }}
            className={cn(
              'mt-2 flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-8 text-center',
              dragging ? 'border-primary bg-primary-soft' : 'border-border-strong bg-surface',
            )}
          >
            <FileUp className="size-6 text-muted" aria-hidden />
            {file ? (
              <p className="text-sm">
                <span className="font-medium">{file.name}</span>{' '}
                <span className="text-muted">({Math.ceil(file.size / 1024)} KB)</span>
              </p>
            ) : (
              <p className="text-sm text-muted">Drop a .csv or .xlsx file here, or</p>
            )}
            <Button type="button" size="sm" onClick={() => fileInput.current?.click()}>
              {file ? 'Choose a different file' : 'Choose file'}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              aria-label="Exported report file"
              className="sr-only"
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          <p className="mt-2 flex max-w-3xl items-start gap-2 text-xs text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-medium text-fg">How to export: </span>
              {EXPORT_HINT}
            </span>
          </p>
        </fieldset>

        {showProblems && problems.length ? (
          <FormAlert>
            <ul className="list-disc pl-4">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </FormAlert>
        ) : null}
        {error?.kind === 'message' ? (
          <FormAlert>
            <p>{error.text}</p>
            {error.rows.length ? (
              <ul className="mt-1 list-disc pl-4">
                {error.rows.map((r) => (
                  <li key={r.row}>
                    Row {r.row}: {r.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </FormAlert>
        ) : null}

        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? 'Comparing…' : 'Compare'}
        </Button>
      </form>

      <Dialog open={error?.kind === 'confirm-dates'} onOpenChange={(o) => !o && setError(null)}>
        {error?.kind === 'confirm-dates' ? (
          <DialogContent title="The file’s dates are different" className="w-[min(480px,92vw)]">
            <p className="text-sm">
              The uploaded report covers {datesText(error.fileDates)}, but you chose{' '}
              {datesText(error.chosenDates)}. Compare anyway using the dates you chose?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={() => setError(null)}>Change dates</Button>
              <Button variant="primary" onClick={() => submit(true)} disabled={create.isPending}>
                Compare anyway
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <RecentRuns />
    </div>
  );
}

function datesText(d: { fromDate: string | null; toDate: string | null }) {
  if (!d.toDate) return 'no readable dates';
  return d.fromDate ? `${formatDate(d.fromDate)} – ${formatDate(d.toDate)}` : `as of ${formatDate(d.toDate)}`;
}

function RecentRuns() {
  const runs = useQuery(q.tieOutRuns());
  return (
    <Card className="mt-8">
      <CardHeader title="Recent comparisons" />
      <div className="px-4 pb-3 pt-2">
        {runs.isError ? (
          <LoadError error={runs.error} onRetry={() => void runs.refetch()} />
        ) : runs.isPending ? (
          <Loading label="Loading comparisons…" className="p-2" />
        ) : runs.data.runs.length === 0 ? (
          <p className="py-2 text-sm text-muted">No comparisons yet.</p>
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Recent comparisons">
            <thead>
              <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                <th scope="col" className="py-2 pr-3">
                  Report
                </th>
                <th scope="col" className="py-2 pr-3">
                  Period
                </th>
                <th scope="col" className="py-2 pr-3">
                  File
                </th>
                <th scope="col" className="py-2 pr-3">
                  Result
                </th>
                <th scope="col" className="py-2">
                  Run on
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.data.runs.map((r) => (
                <tr key={r.id} className="border-b border-border last:border-0">
                  <td className="py-2 pr-3">
                    <Link
                      to="/tie-out/$runId"
                      params={{ runId: String(r.id) }}
                      className="font-medium text-primary hover:underline"
                    >
                      {reportInfo(r.report).name}
                    </Link>
                  </td>
                  <td className="num py-2 pr-3">{periodText(r, formatDate)}</td>
                  <td className="py-2 pr-3 text-muted">
                    {r.fileName ?? '—'} · {basisLabel(r.basis)}
                  </td>
                  <td className="py-2 pr-3">
                    {r.ties ? <Badge tone="positive">Tied</Badge> : <Badge tone="danger">Did not tie</Badge>}
                  </td>
                  <td className="num py-2">{formatDate(localDay(String(r.createdAt)))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}
