/** Reconciliation history by account (spec 5.3): view report, resume, or undo the latest reconciliation. */
import { useMemo, useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { bq, invalidateBanking } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { ReconciliationSummary } from '@/data/banking/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ConfirmDialog } from '@/features/banking/rules/ConfirmDialog';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, localDateOf } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';
import { isReconcilable, pickedAccountId } from './reconcile-math';

const STATUS: Record<
  ReconciliationSummary['status'],
  { label: string; tone: 'positive' | 'warning' | 'neutral' }
> = {
  reconciled: { label: 'Reconciled', tone: 'positive' },
  in_progress: { label: 'In progress', tone: 'warning' },
  voided: { label: 'Undone', tone: 'neutral' },
};

export function ReconcileHistoryPage() {
  const locked = useWriteLock();
  const search = useSearch({ strict: false }) as { accountId?: string };
  const qc = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const feedAccounts = useQuery(bq.accounts());
  const accounts = {
    data: feedAccounts.data?.filter(isReconcilable),
    error: feedAccounts.error,
    isError: feedAccounts.isError,
    refetch: feedAccounts.refetch,
  };
  const [picked, setPicked] = useState(search.accountId ?? '');
  const accountId = pickedAccountId(accounts.data, picked);
  const recs = useQuery(bq.reconciliations(accountId));
  const [undoing, setUndoing] = useState<ReconciliationSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const list = useMemo(
    () =>
      [...(recs.data?.list ?? [])].sort((a, b) =>
        a.endDate < b.endDate ? 1 : a.endDate > b.endDate ? -1 : 0,
      ),
    [recs.data],
  );
  // Only the latest reconciliation that still counts can be undone (later ones depend on it).
  const latest = list.find((r) => r.status !== 'voided');
  const undoableId = latest?.status === 'reconciled' ? latest.id : null;

  const confirmUndo = async () => {
    if (!undoing) return;
    setBusy(true);
    try {
      await bankingDs().undoReconciliation(undoing.id);
      invalidateBanking(qc);
      toast('Reconciliation undone');
      setUndoing(null);
    } catch (err) {
      toast(errorMessage(err), 'info');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1100px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Reconciliation history</h1>
          {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </div>
        <Link
          hidden={locked}
          to="/reconcile"
          search={accountId ? { accountId } : {}}
          className="text-sm font-medium text-primary hover:underline"
        >
          New reconciliation
        </Link>
      </div>

      {accounts.isError ? (
        <LoadError error={accounts.error} onRetry={() => void accounts.refetch()} className="mt-4" />
      ) : !accounts.data ? (
        <Loading />
      ) : (
        <>
          <div className="mt-4 w-80">
            <Label htmlFor="rech-account">Account</Label>
            <Select id="rech-account" value={accountId} onChange={(e) => setPicked(e.target.value)}>
              {accounts.data.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="mt-4">
            {recs.isError ? (
              <LoadError error={recs.error} onRetry={() => void recs.refetch()} />
            ) : !recs.data ? (
              <Loading />
            ) : (
              <HistoryTable list={list} undoableId={undoableId} onUndo={setUndoing} />
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={Boolean(undoing)}
        title="Undo this reconciliation?"
        message="Every transaction in this reconciliation goes back to cleared (not reconciled), and the account's last reconciled balance goes back to the previous statement. You can reconcile the period again afterwards."
        confirmLabel="Undo"
        busy={busy}
        onConfirm={() => void confirmUndo()}
        onCancel={() => setUndoing(null)}
      />
    </div>
  );
}

function HistoryTable({
  list,
  undoableId,
  onUndo,
}: {
  list: ReconciliationSummary[];
  undoableId: string | null;
  onUndo: (r: ReconciliationSummary) => void;
}) {
  const locked = useWriteLock();
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full border-collapse text-sm" aria-label="Reconciliations">
        <thead>
          <tr className="border-b border-border bg-surface-2 text-xs font-semibold uppercase tracking-wide text-muted">
            <th scope="col" className="h-9 px-3 text-left">
              Statement ending date
            </th>
            <th scope="col" className="px-3 text-left">
              Reconciled on
            </th>
            <th scope="col" className="px-3 text-right">
              Ending balance
            </th>
            <th scope="col" className="px-3 text-right">
              Difference
            </th>
            <th scope="col" className="px-3 text-left">
              Status
            </th>
            <th scope="col" className="px-3 text-right">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <tr>
              <td colSpan={6} className="px-3 py-10 text-center text-muted">
                This account hasn’t been reconciled yet.
              </td>
            </tr>
          ) : (
            list.map((r) => (
              <tr key={r.id} className="border-b border-border last:border-b-0 hover:bg-surface-hover">
                <td className="num px-3 py-2">{formatDate(r.endDate)}</td>
                <td className="num px-3 py-2">
                  {r.reconciledAt ? formatDate(localDateOf(r.reconciledAt)) : '—'}
                </td>
                <td className="num px-3 py-2 text-right">
                  {r.endingBalance === null ? '—' : formatMoney(r.endingBalance)}
                </td>
                <td className="num px-3 py-2 text-right">{formatMoney(r.difference)}</td>
                <td className="px-3 py-2">
                  <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                </td>
                <td className="px-3 py-2 text-right">
                  <span className="inline-flex gap-3">
                    {r.status === 'in_progress' ? (
                      <Link
                        hidden={locked}
                        to="/reconcile/$id"
                        params={{ id: r.id }}
                        className="text-sm font-medium text-primary hover:underline"
                      >
                        Resume
                      </Link>
                    ) : (
                      <Link
                        to="/reconcile/$id/report"
                        params={{ id: r.id }}
                        className="text-sm font-medium text-primary hover:underline"
                        aria-label={`View report for statement ending ${formatDate(r.endDate)}`}
                      >
                        View report
                      </Link>
                    )}
                    {r.id === undoableId ? (
                      <button
                        hidden={locked}
                        type="button"
                        className="text-sm font-medium text-danger hover:underline"
                        aria-label={`Undo reconciliation ending ${formatDate(r.endDate)}`}
                        onClick={() => onUndo(r)}
                      >
                        Undo
                      </button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
