import { useAppName } from '@/lib/app-name';
import { Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Badge, Card, CardHeader } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { tieOutApi, type TieOutLine, type TieOutRun } from '@/data/engine/tieOut';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { tieOutDrillDown } from './drillDown';
import { TieOutNeedsCompany } from './TieOutPage';
import {
  badge,
  basisLabel,
  formatDecimal,
  groupBySection,
  isMappable,
  isZeroAmount,
  issueCount,
  linesForTab,
  matchRuleLabel,
  periodText,
  reportInfo,
  runErrorView,
  tabCounts,
  type ResultTab,
  localDay,
} from './tie-out-logic';
import { AppName } from '@/components/brand/AppName';

/** Tie-out results (`/tie-out/$runId`). */
export function TieOutRunPage() {
  const sample = useIsSampleData();
  if (sample) return <TieOutNeedsCompany />;
  return <TieOutResults />;
}

function TieOutResults() {
  const { runId } = useParams({ from: '/app/tie-out/$runId' });
  const run = useQuery(q.tieOutRun(runId));

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <Link to="/tie-out" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> Back to tie-out
      </Link>
      {run.isError ? (
        <LoadError className="mt-6" error={run.error} onRetry={() => void run.refetch()} />
      ) : run.isPending ? (
        <Loading label="Comparing with your books…" />
      ) : (
        <Results run={run.data} />
      )}
    </div>
  );
}

function Results({ run }: { run: TieOutRun }) {
  const appName = useAppName();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const info = reportInfo(run.report);
  const [tab, setTab] = useState<ResultTab>(run.ties ? 'all' : issueCount(run) ? 'differences' : 'all');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const b = badge(run);
  const counts = tabCounts(run);
  const groups = useMemo(() => groupBySection(linesForTab(run, tab)), [run, tab]);
  const mappable = run.unmatchedQbo.filter(isMappable);
  const contactReport = run.report === 'ar-aging' || run.report === 'ap-aging';

  const accounts = useQuery({ ...q.accounts(), enabled: mappable.length > 0 && !contactReport });
  const customers = useQuery({ ...q.customers(), enabled: mappable.length > 0 && run.report === 'ar-aging' });
  const vendors = useQuery({ ...q.vendors(), enabled: mappable.length > 0 && run.report === 'ap-aging' });
  const options = useMemo<ComboOption[]>(() => {
    if (run.report === 'ar-aging')
      return (customers.data ?? []).map((c) => ({ value: c.id, label: c.displayName }));
    if (run.report === 'ap-aging')
      return (vendors.data ?? []).map((v) => ({ value: v.id, label: v.displayName }));
    return (accounts.data ?? [])
      .filter((a) => a.active)
      .map((a) => ({ value: a.id, label: a.name, sub: a.code || undefined }));
  }, [run.report, accounts.data, customers.data, vendors.data]);

  const chosen = Object.entries(mapping).filter(([, v]) => v);

  const apply = useMutation({
    mutationFn: () =>
      tieOutApi.saveMappings(
        run.id,
        chosen.map(([qboKey, id]) =>
          contactReport ? { qboKey, contactId: Number(id) } : { qboKey, accountId: Number(id) },
        ),
        remember,
      ),
    onSuccess: (next) => {
      qc.setQueryData(q.tieOutRun(String(run.id)).queryKey, next);
      void qc.invalidateQueries({ queryKey: ['tie-out', 'runs'] });
      setMapping({});
      setActionError(null);
      toast(next.ties ? 'Compared again: it ties to the cent.' : 'Matches applied and compared again.');
    },
    onError: (err) => {
      const view = runErrorView(err);
      setActionError(view.kind === 'message' ? view.text : errorMessage(err));
    },
  });

  const remove = useMutation({
    mutationFn: () => tieOutApi.deleteRun(run.id),
    onSuccess: () => {
      qc.removeQueries({ queryKey: q.tieOutRun(String(run.id)).queryKey });
      void qc.invalidateQueries({ queryKey: ['tie-out', 'runs'] });
      toast('Comparison deleted.');
      void navigate({ to: '/tie-out' });
    },
    onError: (err) => setActionError(errorMessage(err)),
  });

  const exportCsv = useMutation({
    mutationFn: () => tieOutApi.exportCsv(run.id),
    onSuccess: ({ blob, fileName }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onError: (err) => setActionError(errorMessage(err)),
  });

  const atRun = run.atRunTime;
  const changedSinceRun = atRun && atRun.ties !== run.ties;

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{info.name} tie-out</h1>
          <Badge tone={b.tone} className="px-3 py-1 text-sm" data-testid="tie-out-badge">
            {b.text}
          </Badge>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => exportCsv.mutate()} disabled={exportCsv.isPending}>
            <Download aria-hidden /> Export CSV
          </Button>
          <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden /> Delete
          </Button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card>
          <CardHeader title="QuickBooks export" />
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 px-4 pb-3 pt-2 text-sm">
            <dt className="text-muted">Company</dt>
            <dd>{run.file.company ?? '—'}</dd>
            <dt className="text-muted">Report title</dt>
            <dd>{run.file.title ?? '—'}</dd>
            <dt className="text-muted">Dates in file</dt>
            <dd>{run.file.dateLine ?? '—'}</dd>
            <dt className="text-muted">Method</dt>
            <dd>{basisLabel(run.file.basis)}</dd>
            <dt className="text-muted">File</dt>
            <dd className="break-all">{run.fileName ?? '—'}</dd>
          </dl>
        </Card>
        <Card>
          <CardHeader title={`Compared with ${appName}`} />
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 px-4 pb-3 pt-2 text-sm">
            <dt className="text-muted">Period</dt>
            <dd>{periodText(run, formatDate)}</dd>
            <dt className="text-muted">Method</dt>
            <dd>{basisLabel(run.basis)}</dd>
            <dt className="text-muted">Lines matched</dt>
            <dd className="num">
              {run.counts.matched} of {run.counts.lines}
            </dd>
            <dt className="text-muted">First run</dt>
            <dd>{formatDate(localDay(String(run.createdAt)))}</dd>
          </dl>
          <p className="px-4 pb-3 text-xs text-muted">
            <AppName /> amounts are worked out again from your books each time you open this comparison.
          </p>
        </Card>
      </div>

      {changedSinceRun ? (
        <p role="note" className="mt-3 text-sm text-muted">
          When this comparison was first run it {atRun.ties ? 'tied' : 'did not tie'}; your books have changed
          since then.
        </p>
      ) : null}

      {run.warnings.length ? (
        <div
          role="note"
          className="mt-4 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm"
        >
          <p className="flex items-center gap-2 font-medium">
            <AlertTriangle className="size-4 text-warning" aria-hidden /> Check these first
          </p>
          <ul className="mt-1 list-disc pl-6">
            {run.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {actionError ? (
        <div className="mt-4">
          <FormAlert>{actionError}</FormAlert>
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={(v) => setTab(v as ResultTab)} className="mt-5">
        <TabsList aria-label="Which lines to show">
          <TabsTrigger value="all">All ({counts.all})</TabsTrigger>
          <TabsTrigger value="differences">Differences ({counts.differences})</TabsTrigger>
          <TabsTrigger value="unmatched">Unmatched ({counts.unmatched})</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="mt-3 relative overflow-x-auto rounded-md border border-border bg-surface">
        <LinesTable
          run={run}
          groups={groups}
          subject={info.subject}
          options={options}
          mapping={mapping}
          onMap={(key, value) => setMapping((m) => ({ ...m, [key]: value }))}
        />
      </div>

      {mappable.length && tab !== 'differences' ? (
        <div className="mt-3 flex flex-wrap items-center gap-4 rounded-md border border-border bg-surface-2 px-4 py-3">
          <p className="text-sm text-muted">
            Pick the matching <AppName /> {contactReport ? info.subject.toLowerCase() : 'account'} for
            unmatched lines, then compare again.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={remember} onCheckedChange={(c) => setRemember(c === true)} />
            Remember these matches for future runs
          </label>
          <Button
            variant="primary"
            disabled={chosen.length === 0 || apply.isPending}
            onClick={() => apply.mutate()}
          >
            {apply.isPending ? 'Comparing…' : 'Apply and compare again'}
          </Button>
        </div>
      ) : null}

      <h2 className="mt-6 text-lg font-semibold">Report totals</h2>
      <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-sm" aria-label="Report totals">
          <thead>
            <AmountHeader columns={run.columns} first="Total" second={null} last="Result" />
          </thead>
          <tbody>
            {run.totals.map((t) => (
              <tr key={t.key} className="border-b border-border last:border-0">
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  {t.label}
                </th>
                {run.columns.map((c, i) => (
                  <AmountCells
                    key={c}
                    qbo={t.qbo?.[i] ?? null}
                    evenbooks={t.evenbooks[i] ?? null}
                    diff={t.diff?.[i] ?? null}
                  />
                ))}
                <td className="px-3 py-2">
                  {t.status === 'match' ? (
                    <Badge tone="positive">Agrees</Badge>
                  ) : t.status === 'diff' ? (
                    <Badge tone="danger">Differs</Badge>
                  ) : (
                    <Badge tone="neutral">Not in file</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {tab !== 'differences' && run.unmatchedEvenbooks.length ? (
        <>
          <h2 className="mt-6 text-lg font-semibold">
            In <AppName /> but not in the QuickBooks file
          </h2>
          <p className="text-sm text-muted">
            These have an amount in <AppName /> but no line in the uploaded report. Map a QuickBooks line to
            them above, or look for a missing or renamed{' '}
            {contactReport ? info.subject.toLowerCase() : 'account'}.
          </p>
          <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full border-collapse text-sm" aria-label={`Unmatched ${appName} lines`}>
              <thead>
                <tr className="border-b border-border bg-surface-2 text-xs font-semibold uppercase tracking-wide text-muted">
                  <th scope="col" className="px-3 py-2 text-left">
                    <AppName /> {info.subject.toLowerCase()}
                  </th>
                  {run.columns.map((c) => (
                    <th key={c} scope="col" className="px-3 py-2 text-right">
                      {run.columns.length > 1 ? c : appName}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.unmatchedEvenbooks.map((u, i) => {
                  const href = tieOutDrillDown(run, u);
                  return (
                    <tr
                      key={`${u.accountId ?? ''}-${u.contactId ?? ''}-${i}`}
                      className="border-b border-border last:border-0"
                    >
                      <td className="px-3 py-2">
                        {href ? <DrillLink href={href}>{u.label}</DrillLink> : u.label}
                      </td>
                      {run.columns.map((c, ci) => (
                        <td key={c} className="num px-3 py-2 text-right">
                          {formatDecimal(u.evenbooks[ci])}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent title="Delete this comparison?" className="w-[min(440px,92vw)]">
          <p className="text-sm">
            This removes the saved comparison and its uploaded figures. Your books are not affected.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Internal link for a drill-down href (may carry a query string, so it goes through router history). */
function DrillLink({ href, children }: { href: string; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <a
      href={href}
      className="text-primary hover:underline"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        router.history.push(href);
      }}
    >
      {children}
    </a>
  );
}

function AmountHeader({
  columns,
  first,
  second,
  last,
}: {
  columns: string[];
  first: string;
  second: string | null;
  last: string;
}) {
  const multi = columns.length > 1;
  const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted';
  const sub = (
    <>
      {columns.map((c) => (
        <Fragment key={c}>
          <th scope="col" className={cn(th, 'text-right')}>
            QuickBooks
          </th>
          <th scope="col" className={cn(th, 'text-right')}>
            <AppName />
          </th>
          <th scope="col" className={cn(th, 'text-right')}>
            Difference
          </th>
        </Fragment>
      ))}
    </>
  );
  if (!multi) {
    return (
      <tr className="border-b border-border bg-surface-2">
        <th scope="col" className={cn(th, 'text-left')}>
          {first}
        </th>
        {second ? (
          <th scope="col" className={cn(th, 'text-left')}>
            {second}
          </th>
        ) : null}
        {sub}
        <th scope="col" className={cn(th, 'text-left')}>
          {last}
        </th>
      </tr>
    );
  }
  return (
    <>
      <tr className="bg-surface-2">
        <th scope="col" rowSpan={2} className={cn(th, 'border-b border-border text-left align-bottom')}>
          {first}
        </th>
        {second ? (
          <th scope="col" rowSpan={2} className={cn(th, 'border-b border-border text-left align-bottom')}>
            {second}
          </th>
        ) : null}
        {columns.map((c) => (
          <th key={c} scope="colgroup" colSpan={3} className={cn(th, 'border-l border-border text-center')}>
            {c}
          </th>
        ))}
        <th scope="col" rowSpan={2} className={cn(th, 'border-b border-border text-left align-bottom')}>
          {last}
        </th>
      </tr>
      <tr className="border-b border-border bg-surface-2">{sub}</tr>
    </>
  );
}

function AmountCells({
  qbo,
  evenbooks,
  diff,
}: {
  qbo: string | null;
  evenbooks: string | null;
  diff: string | null;
}) {
  const differs = diff !== null && diff !== undefined && !isZeroAmount(diff);
  return (
    <>
      <td className="num px-3 py-2 text-right">{qbo === null ? '—' : formatDecimal(qbo)}</td>
      <td className="num px-3 py-2 text-right">{evenbooks === null ? '—' : formatDecimal(evenbooks)}</td>
      <td className={cn('num px-3 py-2 text-right', differs && 'font-semibold text-danger')}>
        {diff === null ? '—' : formatDecimal(diff)}
      </td>
    </>
  );
}

function LinesTable({
  run,
  groups,
  subject,
  options,
  mapping,
  onMap,
}: {
  run: TieOutRun;
  groups: ReturnType<typeof groupBySection>;
  subject: string;
  options: ComboOption[];
  mapping: Record<string, string>;
  onMap: (qboKey: string, value: string) => void;
}) {
  const appName = useAppName();
  const span = 3 + run.columns.length * 3;
  return (
    <table className="w-full border-collapse text-sm" aria-label="Line-by-line comparison">
      <thead>
        <AmountHeader
          columns={run.columns}
          first="QuickBooks line"
          second={`${appName} ${subject.toLowerCase()}`}
          last="Match rule"
        />
      </thead>
      {groups.length === 0 ? (
        <tbody>
          <tr>
            <td colSpan={span} className="px-3 py-8 text-center text-muted">
              Nothing to show on this tab.
            </td>
          </tr>
        </tbody>
      ) : (
        groups.map((g) => (
          <tbody key={g.section}>
            <tr className="bg-surface-2/60">
              <th
                scope="colgroup"
                colSpan={span}
                className="px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted"
              >
                {g.section}
              </th>
            </tr>
            {g.lines.map((l) => (
              <LineRow
                key={l.qboKey}
                run={run}
                line={l}
                options={options}
                value={mapping[l.qboKey] ?? ''}
                onMap={onMap}
              />
            ))}
          </tbody>
        ))
      )}
    </table>
  );
}

function LineRow({
  run,
  line,
  options,
  value,
  onMap,
}: {
  run: TieOutRun;
  line: TieOutLine;
  options: ComboOption[];
  value: string;
  onMap: (qboKey: string, value: string) => void;
}) {
  const appName = useAppName();
  const href = line.status === 'unmatched' ? null : tieOutDrillDown(run, line);
  const strong = line.kind !== 'line';
  return (
    <tr className={cn('border-b border-border last:border-0', line.status === 'diff' && 'bg-danger-soft/40')}>
      <td className={cn('px-3 py-2', strong && 'font-semibold')}>
        {line.qboLabel}
        {line.status === 'diff' ? (
          <Badge tone="danger" className="ml-2">
            Differs
          </Badge>
        ) : line.status === 'unmatched' ? (
          <Badge tone="warning" className="ml-2">
            Not matched
          </Badge>
        ) : null}
        {line.notes.length ? <p className="mt-0.5 text-xs text-muted">{line.notes.join(' ')}</p> : null}
      </td>
      <td className="min-w-56 px-3 py-2">
        {isMappable(line) ? (
          <Combobox
            options={options}
            value={value}
            onChange={(v) => onMap(line.qboKey, v)}
            placeholder="Choose a match…"
            ariaLabel={`${appName} match for ${line.qboLabel}`}
          />
        ) : href && line.evenbooksLabel ? (
          <DrillLink href={href}>{line.evenbooksLabel}</DrillLink>
        ) : (
          (line.evenbooksLabel ?? <span className="text-subtle">—</span>)
        )}
      </td>
      {run.columns.map((c, i) => (
        <AmountCells
          key={c}
          qbo={line.qbo[i] ?? null}
          evenbooks={line.status === 'unmatched' ? null : (line.evenbooks[i] ?? null)}
          diff={line.status === 'unmatched' ? null : (line.diff[i] ?? null)}
        />
      ))}
      <td className="px-3 py-2 text-muted">{matchRuleLabel(line.matchRule)}</td>
    </tr>
  );
}
