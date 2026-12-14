import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Budget } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import { AddBudgetDrawer, CopyBudgetDialog } from './BudgetDialogs';
import {
  budgetAbilities,
  listRow,
  ROW_ACTION_LABELS,
  rowActions,
  prefillNote,
  type BudgetRowAction,
} from './budget-logic';

/** Budgets list (Gear → Budgeting): Name, Fiscal year, Interval, Subdivided by, Created, and row actions. */
export function BudgetsListPage() {
  const list = useQuery(q.budgets());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const abilities = budgetAbilities(useCan());
  const actions = rowActions(abilities);
  const [adding, setAdding] = useState(false);
  const [copying, setCopying] = useState<Budget | null>(null);
  const [deleting, setDeleting] = useState<Budget | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['budgets'] });
  const openGrid = (b: Budget) => void navigate({ to: '/budgets/$id', params: { id: b.id } });
  const runReport = (b: Budget, key: 'budget-overview' | 'budget-vs-actuals') =>
    void navigate({ to: '/reports/$key', params: { key }, search: { budgetId: b.id } });

  const remove = useMutation({
    mutationFn: (b: Budget) => ds().deleteBudget(b.id),
    onSuccess: async (_, b) => {
      setDeleting(null);
      await refresh();
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      toast(`Budget “${b.name}” deleted.`);
    },
    onError: (err) => {
      setDeleting(null);
      setActionError(errorMessage(err));
    },
  });

  const run = (b: Budget, a: BudgetRowAction) => {
    setActionError(null);
    if (a === 'edit') openGrid(b);
    else if (a === 'copy') setCopying(b);
    else if (a === 'overview') runReport(b, 'budget-overview');
    else if (a === 'bva') runReport(b, 'budget-vs-actuals');
    else setDeleting(b);
  };

  const budgets = useMemo(() => list.data ?? [], [list.data]);
  // Rebuilt each render (a short list); the action cells close over the current role.
  const columns: ColumnDef<Budget, unknown>[] = [
    { id: 'name', header: 'Name', accessorFn: (b) => b.name },
    { id: 'fiscalYear', header: 'Fiscal year', accessorFn: (b) => listRow(b).fiscalYear },
    { id: 'interval', header: 'Interval', accessorFn: (b) => listRow(b).interval },
    { id: 'subdivided', header: 'Subdivided by', accessorFn: (b) => listRow(b).subdividedBy },
    {
      id: 'created',
      header: 'Created',
      accessorFn: (b) => listRow(b).created,
      cell: ({ row: { original: b } }) => {
        const d = listRow(b).created;
        return <span className="num">{d ? formatDate(d) : ''}</span>;
      },
    },
    {
      id: 'action',
      header: 'Action',
      enableSorting: false,
      meta: { align: 'right', width: '170px' },
      cell: ({ row: { original: b } }) => {
        const [first, ...rest] = actions;
        if (!first) return null;
        return (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <Button variant="link" size="sm" onClick={() => run(b, first)}>
              {ROW_ACTION_LABELS[first]}
            </Button>
            {rest.length ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${b.name}`}>
                    <ChevronDown className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {rest.map((a) => (
                    <span key={a}>
                      {a === 'delete' ? <DropdownMenuSeparator /> : null}
                      <DropdownMenuItem onSelect={() => run(b, a)}>{ROW_ACTION_LABELS[a]}</DropdownMenuItem>
                    </span>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">
          Budgets {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {abilities.create ? (
          <Button variant="cta" onClick={() => setAdding(true)}>
            Add budget
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-muted">
        Plan income and expenses by month, quarter or year, then compare them with what actually happened.
      </p>
      {actionError ? (
        <p role="alert" className="mt-3 rounded-sm border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
          {actionError}
        </p>
      ) : null}
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading budgets…" />
      ) : budgets.length === 0 ? (
        <div className="mt-4 rounded-md border border-border bg-surface px-6 py-12 text-center">
          <p className="font-medium">No budgets yet</p>
          <p className="mt-1 text-sm text-muted">
            {abilities.create
              ? 'Select Add budget to set amounts for each income and expense account.'
              : 'This company has no budgets yet. Someone who can add budgets can set one up.'}
          </p>
        </div>
      ) : (
        <div className="mt-4">
          <DataTable
            ariaLabel="Budgets"
            data={budgets}
            columns={columns}
            getRowId={(b) => b.id}
            onRowClick={abilities.edit || abilities.view ? openGrid : undefined}
            emptyMessage="No budgets."
          />
        </div>
      )}

      <AddBudgetDrawer
        open={adding}
        onOpenChange={setAdding}
        onSave={async (input) => {
          const b = await ds().createBudget(input);
          await refresh();
          setAdding(false);
          const note = prefillNote(b);
          toast(`Budget “${b.name}” added. Enter amounts and select Save.${note ? ` ${note}` : ''}`);
          openGrid(b);
        }}
      />
      <CopyBudgetDialog
        budget={copying}
        onOpenChange={(open) => !open && setCopying(null)}
        onSave={async (input) => {
          if (!copying) return;
          const b = await ds().copyBudget(copying.id, input);
          await refresh();
          setCopying(null);
          toast(`Budget copied to “${b.name}”.`);
        }}
      />
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent title="Delete budget?" className="w-[min(440px,92vw)]">
          <p className="text-sm">
            Delete “{deleting?.name}” and all its amounts? This can’t be undone. Your books are not affected.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting)}
            >
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
