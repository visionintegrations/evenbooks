/** Projects list (hub "Projects"): name, customer, status, dates, income, costs and profit. */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Select } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import type { Project, ProjectProfitRow, ProjectStatus } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { PROJECT_STATUS_LABEL, projectAbilities } from '@/features/time/time-logic';
import { ProjectFormSheet } from './ProjectFormSheet';

export type ProjectRow = Project & { figures?: ProjectProfitRow };

/** Projects in the status filter, matched by name or customer. */
export function filterProjects(
  projects: Project[],
  status: ProjectStatus | 'all',
  search: string,
): Project[] {
  const s = search.trim().toLowerCase();
  return projects.filter(
    (p) =>
      (status === 'all' || p.status === status) &&
      (!s || p.name.toLowerCase().includes(s) || p.customerName.toLowerCase().includes(s)),
  );
}

export const statusTone = (s: ProjectStatus) =>
  s === 'in_progress' ? 'primary' : s === 'completed' ? 'positive' : 'neutral';

export function ProjectsPage() {
  const can = projectAbilities(useCan());
  const projectsQuery = useQuery(q.projects());
  const profit = useQuery({ ...q.projectProfitability(), enabled: can.viewCosts });
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const search0 = useSearch({ strict: false }) as { new?: '1' };
  const [formOpen, setFormOpen] = useState(search0.new === '1');
  const [status, setStatus] = useState<ProjectStatus | 'all'>('in_progress');
  const [search, setSearch] = useState('');

  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const rows = useMemo<ProjectRow[]>(() => {
    const byId = new Map((profit.data?.rows ?? []).map((r) => [r.projectId, r]));
    return filterProjects(projects, status, search).map((p) => ({ ...p, figures: byId.get(p.id) }));
  }, [projects, profit.data, status, search]);

  const columns = useMemo<ColumnDef<ProjectRow, unknown>[]>(() => {
    const money = (
      id: 'income' | 'totalCosts' | 'profit',
      header: string,
    ): ColumnDef<ProjectRow, unknown> => ({
      id,
      header,
      accessorFn: (p) => p.figures?.[id] ?? 0,
      meta: { filterValue: (p) => p.figures?.[id] ?? null, align: 'right', width: '130px' },
      cell: ({ row: { original: p } }) =>
        p.figures ? (
          <Money className={cn(id === 'profit' && p.figures.profit < 0 && 'text-danger')}>
            {formatMoney(p.figures[id])}
          </Money>
        ) : (
          <span className="text-subtle">–</span>
        ),
    });
    return [
      {
        id: 'name',
        header: 'Project name',
        accessorFn: (p) => p.name,
        cell: ({ row: { original: p } }) => <span className="font-medium text-primary">{p.name}</span>,
      },
      { id: 'customer', header: 'Customer', accessorFn: (p) => p.customerName },
      {
        id: 'status',
        meta: { filter: 'choice' },
        header: 'Status',
        accessorFn: (p) => PROJECT_STATUS_LABEL[p.status],
        cell: ({ row: { original: p } }) => (
          <Badge tone={statusTone(p.status)}>{PROJECT_STATUS_LABEL[p.status]}</Badge>
        ),
      },
      {
        id: 'start',
        header: 'Start date',
        accessorFn: (p) => p.startDate ?? '',
        cell: ({ row: { original: p } }) => (
          <span className="num">{p.startDate ? formatDate(p.startDate) : ''}</span>
        ),
      },
      {
        id: 'end',
        header: 'End date',
        accessorFn: (p) => p.endDate ?? '',
        cell: ({ row: { original: p } }) => (
          <span className="num">{p.endDate ? formatDate(p.endDate) : ''}</span>
        ),
      },
      ...(can.viewCosts
        ? [money('income', 'Income'), money('totalCosts', 'Costs'), money('profit', 'Profit')]
        : []),
    ];
  }, [can.viewCosts]);

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Projects {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {can.create ? (
          <Button variant="primary" onClick={() => setFormOpen(true)}>
            New project
          </Button>
        ) : null}
      </div>

      <ProjectFormSheet
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o && search0.new) void navigate({ to: '/projects', search: {}, replace: true });
        }}
        onSaved={(id) => void navigate({ to: '/projects/$id', params: { id } })}
      />

      {projectsQuery.isError ? (
        <LoadError
          className="mt-6"
          error={projectsQuery.error}
          onRetry={() => void projectsQuery.refetch()}
        />
      ) : projectsQuery.isPending ? (
        <Loading label="Loading projects…" />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative">
              <span className="sr-only">Search projects</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by project or customer"
                className="h-8 w-72 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <Select
              aria-label="Status"
              className="w-40"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="in_progress">In progress</option>
              <option value="completed">Completed</option>
              <option value="canceled">Canceled</option>
              <option value="all">All statuses</option>
            </Select>
          </div>
          {profit.isError ? (
            <p className="mt-2 text-sm text-muted" role="status">
              Income, costs and profit couldn’t be loaded.
            </p>
          ) : null}
          <div className="mt-3">
            <DataTable
              ariaLabel="Projects"
              data={rows}
              columns={columns}
              getRowId={(p) => p.id}
              onRowClick={(p) => void navigate({ to: '/projects/$id', params: { id: p.id } })}
              emptyMessage={
                projects.length === 0
                  ? 'No projects yet. Choose New project to track a job’s income, costs and time in one place.'
                  : 'No projects match this view.'
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
