/** Bank rules (spec 5.2): rules in priority order, New rule drawer, Edit / Delete. */
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { bq, invalidateBanking } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { BankRule } from '@/data/banking/types';
import { q } from '@/data/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { useWriteLock } from '@/lib/write-lock';
import { ConfirmDialog } from './ConfirmDialog';
import { conditionsSummary, settingsSummary } from './rule-form';
import { RuleFormDialog } from './RuleFormDialog';

export function RulesPage() {
  const locked = useWriteLock();
  const qc = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const rules = useQuery(bq.rules());
  const bankAccounts = useQuery(bq.accounts());
  const accounts = useQuery(q.accounts());
  const [editing, setEditing] = useState<BankRule | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleting, setDeleting] = useState<BankRule | null>(null);
  const [busy, setBusy] = useState(false);

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of accounts.data ?? []) m.set(a.id, a.name);
    for (const a of bankAccounts.data ?? []) m.set(a.id, a.name);
    return m;
  }, [accounts.data, bankAccounts.data]);
  const name = (id: string) => names.get(id) ?? '—';

  const columns = useMemo<ColumnDef<BankRule, unknown>[]>(
    () => [
      {
        id: 'order',
        header: 'Priority',
        accessorFn: (r) => r.order,
        meta: { width: '80px' },
        cell: (i) => <span className="num">{String(i.getValue())}</span>,
      },
      { id: 'name', header: 'Rule name', accessorFn: (r) => r.name },
      {
        id: 'appliesTo',
        header: 'Applied to',
        accessorFn: (r) => (r.accountId ? name(r.accountId) : 'All bank accounts'),
        cell: ({ row: { original: r } }) => (
          <span>
            {r.accountId ? name(r.accountId) : 'All bank accounts'}
            <span className="block text-xs text-muted">
              {r.direction === 'in' ? 'Money in' : 'Money out'}
            </span>
          </span>
        ),
      },
      {
        id: 'conditions',
        header: 'Conditions',
        accessorFn: (r) => conditionsSummary(r),
        cell: ({ row: { original: r } }) => <span className="text-muted">{conditionsSummary(r)}</span>,
      },
      {
        id: 'settings',
        header: 'Settings',
        accessorFn: (r) => settingsSummary(r, name),
        cell: ({ row: { original: r } }) => settingsSummary(r, name),
      },
      {
        id: 'autoAdd',
        header: 'Auto-add',
        accessorFn: (r) => (r.autoAdd ? 'Yes' : 'No'),
        meta: { filter: 'choice', width: '96px' },
        cell: ({ row: { original: r } }) =>
          r.autoAdd ? <Badge tone="positive">Yes</Badge> : <span className="text-muted">No</span>,
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '130px' },
        cell: ({ row: { original: r } }) => (
          <span className="inline-flex gap-3">
            <button
              hidden={locked}
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              aria-label={`Edit ${r.name}`}
              onClick={() => {
                setEditing(r);
                setFormOpen(true);
              }}
            >
              Edit
            </button>
            <button
              hidden={locked}
              type="button"
              className="text-sm font-medium text-danger hover:underline"
              aria-label={`Delete ${r.name}`}
              onClick={() => setDeleting(r)}
            >
              Delete
            </button>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [names, locked],
  );

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await bankingDs().deleteRule(deleting.id);
      invalidateBanking(qc);
      toast(`Rule "${deleting.name}" deleted`);
      setDeleting(null);
    } catch (err) {
      toast(errorMessage(err), 'info');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Rules</h1>
          {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </div>
        <div className="flex items-center gap-2">
          <Link to="/banking" className="text-sm font-medium text-primary hover:underline">
            Bank transactions
          </Link>
          <Button
            variant="primary"
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            New rule
          </Button>
        </div>
      </div>
      <p className="mt-1 text-sm text-muted">
        Rules run in priority order on transactions for review. The first rule that matches is used.
      </p>

      <div className="mt-4">
        {rules.isError ? (
          <LoadError error={rules.error} onRetry={() => void rules.refetch()} />
        ) : !rules.data ? (
          <Loading />
        ) : (
          <DataTable
            ariaLabel="Bank rules"
            data={rules.data}
            columns={columns}
            getRowId={(r) => r.id}
            emptyMessage="No rules yet. Create one to categorize repeat transactions automatically."
          />
        )}
      </div>

      <RuleFormDialog open={formOpen} rule={editing} onOpenChange={setFormOpen} />
      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete rule?"
        message={`"${deleting?.name ?? ''}" will stop applying to new transactions. Transactions it already categorized stay as they are.`}
        confirmLabel="Delete"
        busy={busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
