/** Project page: header, then Overview, Transactions, Time activity and Project reports tabs. */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ChevronDown, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge, Card, Money } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { PROJECT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Project, ProjectStatus, ProjectSummary } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { toCents } from '@/lib/api/normalize';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { flattenRows, type ReportTable } from '@/features/reports/report-model';
import { PartialListNotice, TimeEntriesTable } from '@/features/time/TimeEntriesTable';
import {
  formatDuration,
  formatMargin,
  PROJECT_STATUS_LABEL,
  PROJECT_TRANSITIONS,
  projectAbilities,
  type ProjectAbilities,
} from '@/features/time/time-logic';
import { useTimeLookups } from '@/features/time/use-time-lookups';
import { ProjectFormSheet } from './ProjectFormSheet';
import { statusTone } from './ProjectsPage';

const STATUS_ACTION: Record<ProjectStatus, string> = {
  in_progress: 'Reopen project',
  completed: 'Mark as completed',
  canceled: 'Cancel project',
};

export function ProjectDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const project = useQuery(q.project(id));
  if (project.isError)
    return <LoadError className="mx-6 mt-10" error={project.error} onRetry={() => void project.refetch()} />;
  if (!project.data) return <Loading label="Loading project…" />;
  return <ProjectView project={project.data} />;
}

function ProjectView({ project }: { project: Project }) {
  const can = projectAbilities(useCan());
  const sample = useIsSampleData();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState('overview');

  const refresh = () =>
    Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const setStatus = async (status: ProjectStatus) => {
    setError(null);
    try {
      await ds().setProjectStatus(project.id, status);
      await refresh();
      toast(`${project.name} is now ${PROJECT_STATUS_LABEL[status].toLowerCase()}.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete the project “${project.name}”?`)) return;
    setError(null);
    try {
      await ds().deleteProject(project.id);
      await refresh();
      toast(`Project “${project.name}” deleted.`);
      void navigate({ to: '/projects' });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <Link to="/projects" className="text-sm text-primary hover:underline">
        ← Projects
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {project.name} {sample ? <Badge tone="warning">Sample data</Badge> : null}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
            <Link
              to="/customers/$id"
              params={{ id: project.customerId }}
              className="font-medium text-primary hover:underline"
            >
              {project.customerName}
            </Link>
            <Badge tone={statusTone(project.status)}>{PROJECT_STATUS_LABEL[project.status]}</Badge>
            {project.startDate || project.endDate ? (
              <span className="num">
                {project.startDate ? formatDate(project.startDate) : '…'} –{' '}
                {project.endDate ? formatDate(project.endDate) : '…'}
              </span>
            ) : null}
          </p>
          {project.description ? <p className="mt-2 max-w-2xl text-sm">{project.description}</p> : null}
        </div>
        <div className="flex gap-2">
          {can.timeCreate ? (
            <Button asChild>
              <Link to="/time/new" search={{ projectId: project.id }}>
                Add time
              </Link>
            </Button>
          ) : null}
          {can.edit ? <Button onClick={() => setEditOpen(true)}>Edit</Button> : null}
          {can.edit || can.remove ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label="More project actions">
                  More <ChevronDown className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {can.edit
                  ? PROJECT_TRANSITIONS[project.status].map((s) => (
                      <DropdownMenuItem key={s} onSelect={() => void setStatus(s)}>
                        {STATUS_ACTION[s]}
                      </DropdownMenuItem>
                    ))
                  : null}
                {can.remove ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void remove()}>Delete project</DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      <div className="mt-3 max-w-xl">
        <FormAlert>{error}</FormAlert>
      </div>

      <ProjectFormSheet open={editOpen} onOpenChange={setEditOpen} project={project} />

      <Tabs value={tab} onValueChange={setTab} className="mt-4">
        <TabsList aria-label="Project">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          {can.viewTransactions ? <TabsTrigger value="transactions">Transactions</TabsTrigger> : null}
          {/* Both read time entries (the engine checks TimeActivity:View). */}
          {can.timeView ? <TabsTrigger value="time">Time activity</TabsTrigger> : null}
          {can.timeView ? <TabsTrigger value="reports">Project reports</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="overview" className="pt-4">
          <Overview projectId={project.id} can={can} />
        </TabsContent>
        {can.viewTransactions ? (
          <TabsContent value="transactions" className="pt-4">
            <Transactions projectId={project.id} />
          </TabsContent>
        ) : null}
        {can.timeView ? (
          <>
            <TabsContent value="time" className="pt-4">
              <ProjectTime projectId={project.id} can={can} />
            </TabsContent>
            <TabsContent value="reports" className="pt-4">
              <Reports projectId={project.id} can={can} />
            </TabsContent>
          </>
        ) : null}
      </Tabs>
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'danger' }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={cn('num mt-1 text-2xl font-semibold', tone === 'danger' && 'text-danger')}>{value}</p>
      {sub ? <p className="mt-1 text-xs text-muted">{sub}</p> : null}
    </Card>
  );
}

const LABOR_NOTE =
  'Labor cost is hours × each employee’s cost rate. It is for project profit only and is not posted to the books.';

function Overview({ projectId, can }: { projectId: string; can: ProjectAbilities }) {
  const summary = useQuery(q.projectSummary(projectId));
  if (summary.isError) return <LoadError error={summary.error} onRetry={() => void summary.refetch()} />;
  if (!summary.data) return <Loading label="Loading figures…" />;
  const s = summary.data;
  const costs = s.totalCosts !== undefined && can.viewCosts;
  return (
    <div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Income" value={formatMoney(s.income, { symbol: true })} />
        {costs ? (
          <>
            <Tile
              label="Costs"
              value={formatMoney(s.totalCosts!, { symbol: true })}
              sub={`${formatMoney(s.costsInBooks ?? 0, { symbol: true })} in the books + ${formatMoney(s.laborCost ?? 0, { symbol: true })} labor`}
            />
            <Tile
              label="Profit"
              value={formatMoney(s.profit ?? 0, { symbol: true })}
              sub={`Margin ${formatMargin(s.marginPercent)}`}
              tone={(s.profit ?? 0) < 0 ? 'danger' : undefined}
            />
          </>
        ) : null}
        <Tile
          label="Unbilled time"
          value={formatMoney(s.unbilledTimeAmount, { symbol: true })}
          sub={`${s.hours.toFixed(2)} hours logged`}
        />
      </div>
      {costs ? (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-muted">
          <Info className="mt-0.5 size-3.5 shrink-0" /> {LABOR_NOTE}
        </p>
      ) : null}
    </div>
  );
}

function Transactions({ projectId }: { projectId: string }) {
  const report = useQuery(q.projectTransactions(projectId));
  if (report.isError) return <LoadError error={report.error} onRetry={() => void report.refetch()} />;
  if (!report.data) return <Loading label="Loading transactions…" />;
  return <ReportTableView table={report.data} empty="No transactions are tagged with this project yet." />;
}

/** Plain table for a transaction list report. */
export function ReportTableView({ table, empty }: { table: ReportTable; empty: string }) {
  const rows = flattenRows(table.rows).filter(({ row }) => row.kind === 'data' || row.kind === 'total');
  if (!rows.length) return <p className="py-6 text-sm text-muted">{empty}</p>;
  return (
    <div className="relative overflow-x-auto">
      {table.notice ? <p className="mb-2 text-sm text-muted">{table.notice}</p> : null}
      <table className="w-full text-sm" aria-label={table.title}>
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
            {table.columns.map((c) => (
              <th key={c.key} className={cn('px-2 py-1.5', c.type === 'money' && 'text-right')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row }) => (
            <tr
              key={row.id}
              className={cn('border-b border-border', row.kind === 'total' && 'font-semibold')}
            >
              {table.columns.map((c) => {
                const v = row.cells[c.key];
                return (
                  <td key={c.key} className={cn('px-2 py-1.5', c.type === 'money' && 'num text-right')}>
                    {c.type === 'money' && typeof v === 'number'
                      ? formatMoney(toCents(v))
                      : c.type === 'date' && typeof v === 'string' && v
                        ? formatDate(v)
                        : (v ?? '')}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProjectTime({ projectId, can }: { projectId: string; can: ProjectAbilities }) {
  const lookups = useTimeLookups();
  const entries = useQuery(q.timeActivities({ projectId }));
  if (entries.isError) return <LoadError error={entries.error} onRetry={() => void entries.refetch()} />;
  if (!entries.data) return <Loading label="Loading time…" />;
  return (
    <>
      <PartialListNotice shown={entries.data.rows.length} total={entries.data.total} />
      <TimeEntriesTable
        entries={entries.data.rows}
        columnFilters={entries.data.rows.length >= entries.data.total}
        lookups={lookups}
        showLaborCost={can.viewCosts}
        emptyMessage="No time logged on this project yet. Choose Add time to record hours."
      />
    </>
  );
}

function Reports({ projectId, can }: { projectId: string; can: ProjectAbilities }) {
  const summary = useQuery(q.projectSummary(projectId));
  const time = useQuery(q.projectTimeReport(projectId));
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section aria-labelledby="pr-profit">
        <h2 id="pr-profit" className="text-base font-semibold">
          Project profitability
        </h2>
        {summary.isError ? (
          <LoadError error={summary.error} onRetry={() => void summary.refetch()} />
        ) : !summary.data ? (
          <Loading />
        ) : (
          <ProfitTable s={summary.data} viewCosts={can.viewCosts} />
        )}
      </section>
      <section aria-labelledby="pr-time">
        <h2 id="pr-time" className="text-base font-semibold">
          Time by employee
        </h2>
        {time.isError ? (
          <LoadError error={time.error} onRetry={() => void time.refetch()} />
        ) : !time.data ? (
          <Loading />
        ) : time.data.length === 0 ? (
          <p className="py-4 text-sm text-muted">No time on this project yet.</p>
        ) : (
          <table className="mt-2 w-full text-sm" aria-label="Time by employee">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                <th className="py-1.5">Name</th>
                <th className="py-1.5 text-right">Hours</th>
                <th className="py-1.5 text-right">Billable amount</th>
              </tr>
            </thead>
            <tbody>
              {time.data.map((g) => (
                <tr key={g.key} className="border-b border-border">
                  <td className="py-1.5">{g.name}</td>
                  <td className="num py-1.5 text-right">{formatDuration(g.minutes)}</td>
                  <td className="py-1.5 text-right">
                    <Money>{formatMoney(g.amount)}</Money>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function ProfitTable({ s, viewCosts }: { s: ProjectSummary; viewCosts: boolean }) {
  const line = (label: string, cents: number, strong = false) => (
    <tr className={cn('border-b border-border', strong && 'font-semibold')}>
      <td className="py-1.5">{label}</td>
      <td className="py-1.5 text-right">
        <Money className={cn(cents < 0 && 'text-danger')}>{formatMoney(cents, { symbol: true })}</Money>
      </td>
    </tr>
  );
  return (
    <table className="mt-2 w-full text-sm" aria-label="Project profitability">
      <tbody>
        {line('Income', s.income, true)}
        {viewCosts && s.totalCosts !== undefined ? (
          <>
            {line('Costs in the books', s.costsInBooks ?? 0)}
            {line('Labor cost (time, not in the books)', s.laborCost ?? 0)}
            {line('Total costs', s.totalCosts, true)}
            {line('Profit', s.profit ?? 0, true)}
            <tr>
              <td className="py-1.5">Margin</td>
              <td className="num py-1.5 text-right">{formatMargin(s.marginPercent)}</td>
            </tr>
          </>
        ) : (
          <tr>
            <td colSpan={2} className="py-2 text-xs text-muted">
              Your role can’t see project costs and profit.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
