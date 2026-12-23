/** Reconcile, step 1 (spec 5.3): account, statement dates and ending balance, optional service charge / interest. */
import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/input';
import { Badge, Card } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { isUndepositedFunds } from '@/lib/accounts';
import { bq } from '@/data/banking/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { isReconcilable, pickedAccountId } from './reconcile-math';
import { StartForm } from './ReconcileStartForm';

export function ReconcileStartPage() {
  const search = useSearch({ strict: false }) as { accountId?: string };
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const feedAccounts = useQuery(bq.accounts());
  // The feed list carries no slug; the chart of accounts does. Undeposited Funds is never reconciled.
  const chart = useQuery(q.accounts());
  const hidden = new Set((chart.data ?? []).filter(isUndepositedFunds).map((a) => a.id));
  const accounts = {
    data:
      feedAccounts.data && chart.data
        ? feedAccounts.data.filter((a) => isReconcilable(a) && !hidden.has(a.id))
        : undefined,
    isError: feedAccounts.isError || chart.isError,
  };
  const [picked, setPicked] = useState<string>(search.accountId ?? '');
  const accountId = pickedAccountId(accounts.data, picked);
  const recs = useQuery(bq.reconciliations(accountId));
  const qc = useQueryClient();
  const meta = recs.data?.meta;

  return (
    <div className="mx-auto max-w-[960px] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Bank reconciliation</h1>
          {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </div>
        <Link
          to="/reconcile/history"
          search={accountId ? { accountId } : {}}
          className="text-sm font-medium text-primary hover:underline"
        >
          History by account
        </Link>
      </div>
      <p className="mt-1 text-sm text-muted">
        Have your bank or card statement in front of you. Choose the account, then copy the statement dates
        and ending balance below.
      </p>

      {accounts.isError ? (
        <LoadError
          error={feedAccounts.error ?? chart.error}
          onRetry={() => {
            if (feedAccounts.isError) void feedAccounts.refetch();
            if (chart.isError) void chart.refetch();
          }}
          className="mt-4"
        />
      ) : !accounts.data ? (
        <Loading />
      ) : (
        <Card className="mt-4 p-5">
          <div className="w-80">
            <Label htmlFor="rec-account">Account</Label>
            <Select id="rec-account" value={accountId} onChange={(e) => setPicked(e.target.value)}>
              {accounts.data.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>

          {recs.isError ? (
            <LoadError error={recs.error} onRetry={() => void recs.refetch()} className="mt-4" />
          ) : !meta ? (
            <Loading />
          ) : !meta.isSupported ? (
            <p role="alert" className="mt-4 text-sm text-danger">
              {meta.unsupportedReason ?? 'This account can’t be reconciled.'}
            </p>
          ) : (
            <>
              <dl className="mt-4 flex flex-wrap gap-8 text-sm">
                <div>
                  <dt className="text-muted">Last statement ending date</dt>
                  <dd className="num font-medium">
                    {meta.lastReconciledEndDate ? formatDate(meta.lastReconciledEndDate) : 'Never reconciled'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Beginning balance</dt>
                  <dd className="num font-medium">{formatMoney(meta.beginningBalance, { symbol: true })}</dd>
                </div>
              </dl>
              {meta.inProgressId ? (
                <div className="mt-4 flex items-center gap-3 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm">
                  <span>You have a reconciliation in progress for this account.</span>
                  <Button
                    readOnlyOk
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      void navigate({ to: '/reconcile/$id', params: { id: meta.inProgressId! } })
                    }
                  >
                    Resume reconciling
                  </Button>
                </div>
              ) : null}
              <StartForm
                key={accountId}
                accountId={accountId}
                meta={meta}
                onStarted={(id) => {
                  void qc.invalidateQueries({ queryKey: ['banking'] });
                  void navigate({ to: '/reconcile/$id', params: { id } });
                }}
              />
            </>
          )}
        </Card>
      )}
    </div>
  );
}
