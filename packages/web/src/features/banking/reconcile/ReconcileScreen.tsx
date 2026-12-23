/** Reconcile, step 2 (spec 5.3): tick cleared items until the Difference is 0.00, then Finish now. */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Scale } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { bq, invalidateBanking } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { ReconciliationDetail } from '@/data/banking/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { FormTitleBar } from '@/features/expenses/purchase-form';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';
import {
  carryTicks,
  checkedKeys,
  clearedTotals,
  displayedIds,
  isCard,
  rowsForTab,
  sideLabels,
  type ReconcileTab,
} from './reconcile-math';
import { ReconcileTable } from './ReconcileTable';

export function ReconcileScreen() {
  const { id } = useParams({ strict: false }) as { id: string };
  const detail = useQuery(bq.reconciliation(id));
  if (detail.isError)
    return <LoadError error={detail.error} onRetry={() => void detail.refetch()} className="mt-10" />;
  if (!detail.data) return <Loading />;
  if (detail.data.summary.status !== 'in_progress')
    return (
      <div className="mx-auto max-w-xl p-10 text-sm">
        <p>This reconciliation is {detail.data.summary.status === 'reconciled' ? 'finished' : 'undone'}.</p>
        <Link
          to="/reconcile/$id/report"
          params={{ id }}
          className="mt-2 inline-block font-medium text-primary"
        >
          View report
        </Link>
      </div>
    );
  return <Workspace key={id} detail={detail.data} />;
}

function Workspace({ detail }: { detail: ReconciliationDetail }) {
  const locked = useWriteLock();
  const { summary } = detail;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const sample = useIsSampleData();
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(detail.rows.filter((r) => r.checked).map((r) => r.key)),
  );
  const [rows, setRows] = useState(detail.rows);
  const [ticksChanged, setTicksChanged] = useState(false);
  if (rows !== detail.rows) {
    const carried = carryTicks(rows, detail.rows, checked);
    setRows(detail.rows);
    setChecked(carried.checked);
    if (carried.changed) setTicksChanged(true);
  }
  const [tab, setTab] = useState<ReconcileTab>('all');
  const [endingText, setEndingText] = useState(formatMoney(summary.endingBalance ?? 0).replace(/,/g, ''));
  const [editingEnding, setEditingEnding] = useState(false);
  const [busy, setBusy] = useState<'save' | 'finish' | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const ending = parseMoney(endingText);
  const totals = useMemo(
    () => clearedTotals(detail.rows, checked, summary.beginningBalance, detail.accountType),
    [detail.rows, checked, summary.beginningBalance, detail.accountType],
  );
  const difference = ending === null ? null : ending - totals.cleared;
  const labels = sideLabels(detail.accountType);
  const visible = rowsForTab(detail.rows, tab);

  const close = () => void navigate({ to: '/reconcile', search: { accountId: summary.accountId } });

  const run = async (kind: 'save' | 'finish') => {
    if (ending === null) return;
    setBusy(kind);
    setServerError(null);
    setTicksChanged(false);
    const keys = checkedKeys(detail.rows, checked);
    const shown = displayedIds(detail.rows);
    try {
      if (kind === 'save') {
        await bankingDs().saveReconciliation(summary.id, keys, ending, shown);
        invalidateBanking(qc);
        toast('Reconciliation saved for later');
        close();
      } else {
        await bankingDs().finishReconciliation(summary.id, keys, ending, shown);
        invalidateBanking(qc);
        toast(`${detail.accountName} reconciled`);
        void navigate({ to: '/reconcile/$id/report', params: { id: summary.id } });
      }
    } catch (err) {
      if (err instanceof ApiError && err.codes.includes('BANK_RECONCILIATION_TRANSACTIONS_CHANGED')) {
        await qc.invalidateQueries({ queryKey: bq.reconciliation(summary.id).queryKey });
        setServerError(
          'Some transactions changed after you opened this list. Check your ticks and try again.',
        );
      } else {
        setServerError(errorMessage(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const toggle = (key: string, on: boolean) =>
    setChecked((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const toggleAll = (on: boolean) =>
    setChecked((s) => {
      const next = new Set(s);
      for (const r of visible) {
        if (on) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });

  return (
    <div className="flex h-full flex-col bg-bg">
      <FormTitleBar icon={Scale} title={`Reconcile ${detail.accountName}`} sample={sample} onClose={close} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          <p className="text-sm text-muted">
            Statement ending date{' '}
            <span className="num font-medium text-fg">{formatDate(summary.endDate)}</span>
            {isCard(detail.accountType) ? ' · Balances are the amount you owe' : null}
          </p>

          <section
            aria-label="Reconcile summary"
            className="mt-3 flex flex-wrap items-end gap-8 rounded-md border border-border bg-surface px-5 py-4"
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                Statement ending balance
              </p>
              {editingEnding ? (
                <Input
                  aria-label="Statement ending balance"
                  className="mt-1 w-40"
                  inputMode="decimal"
                  autoFocus
                  value={endingText}
                  aria-invalid={ending === null || undefined}
                  onChange={(e) => setEndingText(e.target.value)}
                  onBlur={() => ending !== null && setEditingEnding(false)}
                  onKeyDown={(e) => e.key === 'Enter' && ending !== null && setEditingEnding(false)}
                />
              ) : (
                <p className="num text-xl font-semibold" data-testid="ending-balance">
                  {formatMoney(ending ?? 0, { symbol: true })}
                  <button
                    hidden={locked}
                    type="button"
                    className="ml-2 text-sm font-medium text-primary hover:underline"
                    onClick={() => setEditingEnding(true)}
                  >
                    Edit
                  </button>
                </p>
              )}
            </div>
            <span className="pb-1 text-xl text-muted" aria-hidden>
              −
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Cleared balance</p>
              <p className="num text-xl font-semibold" data-testid="cleared-balance">
                {formatMoney(totals.cleared, { symbol: true })}
              </p>
              <p className="num text-xs text-muted">
                {formatMoney(summary.beginningBalance, { symbol: true })} beginning · {totals.paymentsCount}{' '}
                {labels.payments.toLowerCase()} {formatMoney(totals.payments)} · {totals.depositsCount}{' '}
                {labels.deposits.toLowerCase()} {formatMoney(totals.deposits)}
              </p>
            </div>
            <span className="pb-1 text-xl text-muted" aria-hidden>
              =
            </span>
            <div aria-live="polite">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Difference</p>
              <p
                className={`num text-xl font-semibold ${difference === 0 ? 'text-positive' : ''}`}
                data-testid="difference"
              >
                {difference === null ? '—' : formatMoney(difference, { symbol: true })}
              </p>
            </div>
          </section>

          {ticksChanged ? (
            <p
              role="status"
              className="mt-3 rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg"
            >
              A transaction you ticked was changed or removed. Check your ticks before you finish.
            </p>
          ) : null}

          <Tabs value={tab} onValueChange={(v) => setTab(v as ReconcileTab)} className="mt-5">
            <TabsList aria-label="Show">
              <TabsTrigger value="payments">{labels.payments}</TabsTrigger>
              <TabsTrigger value="deposits">{labels.deposits}</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="mt-3">
            <ReconcileTable
              accountType={detail.accountType}
              rows={visible}
              checked={checked}
              onToggle={toggle}
              onToggleAll={toggleAll}
            />
          </div>
          <div className="mt-3">
            <FormAlert>{serverError}</FormAlert>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <div className="ml-auto flex gap-2">
          <Button
            variant="footer"
            disabled={busy !== null || ending === null}
            onClick={() => void run('save')}
          >
            {busy === 'save' ? 'Saving…' : 'Save for later'}
          </Button>
          <Button
            variant="footer-primary"
            disabled={busy !== null || difference !== 0}
            title={difference !== 0 ? 'The difference must be 0.00 to finish.' : undefined}
            onClick={() => void run('finish')}
          >
            {busy === 'finish' ? 'Finishing…' : 'Finish now'}
          </Button>
        </div>
      </div>
    </div>
  );
}
