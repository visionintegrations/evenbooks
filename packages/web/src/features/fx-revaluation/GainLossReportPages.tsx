/**
 * M8-FX slice 4: "Realized Gain and Loss" and "Unrealized Gain and Loss" in the report centre (Ledgers and
 * accountant tools), with Revalue now and the revaluation history on the unrealized one
 * (design/m8-fx-multi-currency.md, "Slice 4 web"). The engine computes every figure; this screen only shows them.
 */
import { useState, type ReactNode } from 'react';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ } from '@/data/fx-queries';
import { useIsSampleData } from '@/data/use-sample-data';
import { InternalLink } from '@/features/attachments/InternalLink';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, type Cents } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';
import { createRevaluation, fxRevalQ, voidRevaluation } from './fx-reval-data';
import {
  checkRevalueForm,
  itemHref,
  lastMonthEnd,
  realizedHref,
  revalueFormFrom,
  type RevalueForm,
  type Revaluation,
  type UnrealizedReport,
} from './fx-reval-model';

export const REALIZED_REPORT_KEY = 'realized-gain-loss';
export const UNREALIZED_REPORT_KEY = 'unrealized-gain-loss';

const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted';
const signed = (c: Cents) => formatMoney(c, { symbol: true });

/** Back link, title, intro, and the gate: sample data or multi-currency off show a note instead of the report. */
function Frame({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  const sample = useIsSampleData();
  const settings = useQuery(fxQ.settings());
  const body = () => {
    if (sample)
      return (
        <p className="text-sm text-muted">
          Sample data has no foreign-currency activity. Sign in to a company to run this report.
        </p>
      );
    if (settings.isError) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
    if (settings.isPending) return <Loading />;
    if (!settings.data?.enabled)
      return (
        <p className="text-sm text-muted">
          Multi-currency is off for this company, so there are no exchange gains or losses.{' '}
          <Link to="/settings" search={{ tab: 'advanced' }} className="text-primary hover:underline">
            Currency settings
          </Link>
        </p>
      );
    return children;
  };
  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <p className="text-sm">
        <Link to="/reports" className="text-primary hover:underline">
          Back to reports
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">{intro}</p>
      <div className="mt-4">{body()}</div>
    </div>
  );
}

// --- Realized --------------------------------------------------------------------------------------------------

export function RealizedGainLossReportPage() {
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  return (
    <Frame
      title="Realized Gain and Loss"
      intro="Exchange gains and losses booked when foreign-currency invoices, bills and credits were settled at a rate different from their own. Gains are positive, losses negative. Month-end revaluations are not included: they reverse the next day."
    >
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <Label htmlFor="fx-realized-from">From</Label>
          <Input id="fx-realized-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="fx-realized-to">To</Label>
          <Input id="fx-realized-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      <div className="mt-6">
        <RealizedBody from={from} to={to} />
      </div>
    </Frame>
  );
}

function RealizedBody({ from, to }: { from: string; to: string }) {
  const report = useQuery(fxRevalQ.realized(from, to));
  if (!from || !to) return <p className="text-sm text-muted">Choose a start and end date.</p>;
  if (to < from) return <p className="text-sm text-danger">The end date is before the start date.</p>;
  if (report.isError) return <LoadError error={report.error} onRetry={() => void report.refetch()} />;
  if (report.isPending) return <Loading label="Running the report…" />;
  const r = report.data;
  if (!r.lines.length)
    return <p className="text-sm text-muted">No exchange gains or losses in this period.</p>;
  return (
    <div className="space-y-6">
      <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-sm" aria-label="Realized gain and loss by type">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              <th scope="col" className={`${th} text-left`}>
                Transaction type
              </th>
              <th scope="col" className={`${th} text-right`}>
                Gain or loss ({r.home})
              </th>
            </tr>
          </thead>
          <tbody>
            {r.byType.map((t) => (
              <tr key={t.transactionType} className="border-b border-border">
                <td className="px-3 py-1.5">{t.type}</td>
                <td className="px-3 py-1.5 text-right">
                  <Money>{signed(t.gainLoss)}</Money>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-sm" aria-label="Realized gain and loss">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              <th scope="col" className={`${th} text-left`}>
                Date
              </th>
              <th scope="col" className={`${th} text-left`}>
                Transaction type
              </th>
              <th scope="col" className={`${th} text-left`}>
                No.
              </th>
              <th scope="col" className={`${th} text-right`}>
                Gain or loss ({r.home})
              </th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => {
              const href = realizedHref(l.transactionType, l.transactionId);
              return (
                <tr key={`${l.transactionType}:${l.transactionId}:${i}`} className="border-b border-border">
                  <td className="num px-3 py-1.5">{formatDate(l.date)}</td>
                  <td className="px-3 py-1.5">{l.type}</td>
                  <td className="px-3 py-1.5">
                    {href ? (
                      <InternalLink href={href} className="text-primary hover:underline">
                        {l.number || 'Open'}
                      </InternalLink>
                    ) : (
                      l.number
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Money>{signed(l.gainLoss)}</Money>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-surface-2 font-semibold">
              <td colSpan={3} className="px-3 py-2">
                Total
              </td>
              <td className="px-3 py-2 text-right" data-testid="fx-realized-total">
                <Money>{signed(r.total)}</Money>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// --- Unrealized ------------------------------------------------------------------------------------------------

export function UnrealizedGainLossReportPage() {
  const [asOf, setAsOf] = useState(() => lastMonthEnd(todayIso()));
  return (
    <Frame
      title="Unrealized Gain and Loss"
      intro="What open foreign-currency invoices, bills, credits and bank or card balances would gain or lose if they were valued at the exchange rate on this date. Nothing is posted until you revalue; a revaluation reverses itself the next day."
    >
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <Label htmlFor="fx-unrealized-asof">As of</Label>
          <Input id="fx-unrealized-asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </div>
      </div>
      <div className="mt-6">
        <UnrealizedBody asOf={asOf} />
      </div>
      <RevaluationHistory />
    </Frame>
  );
}

function UnrealizedBody({ asOf }: { asOf: string }) {
  const report = useQuery(fxRevalQ.unrealized(asOf));
  const [revaluing, setRevaluing] = useState(false);
  if (!asOf) return <p className="text-sm text-muted">Choose a date.</p>;
  if (report.isError) return <LoadError error={report.error} onRetry={() => void report.refetch()} />;
  if (report.isPending) return <Loading label="Running the report…" />;
  const r = report.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" data-testid="fx-unrealized-rates">
          {r.rates.length
            ? `Rates on ${formatDate(r.asOf)}: ${r.rates.map((x) => `1 ${x.currency} = ${x.rate} ${r.home}`).join(' · ')}`
            : 'No foreign-currency balances are open on this date.'}
        </p>
        {r.items.length ? (
          <Button variant="primary" onClick={() => setRevaluing(true)}>
            Revalue now
          </Button>
        ) : null}
      </div>
      {r.posted ? (
        <p
          className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm"
          data-testid="fx-posted-note"
        >
          A revaluation is posted for this date ({signed(r.posted.gainLoss)}). Revaluing again replaces it.
        </p>
      ) : null}
      {r.items.length ? <ItemsTable report={r} /> : null}
      {r.notRevalued.length ? (
        <div role="note" className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          <p className="font-medium">Not revalued</p>
          <p className="mt-1 text-muted">
            These balances can’t be valued exactly from the ledger, so a revaluation leaves them alone:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {r.notRevalued.map((n) => (
              <li key={n.key}>
                {n.kindLabel} {n.number} {n.currency ? `(${n.currency})` : ''}
                {n.reason ? `: ${n.reason}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {revaluing ? <RevalueDialog report={r} onClose={() => setRevaluing(false)} /> : null}
    </div>
  );
}

function ItemsTable({ report: r }: { report: UnrealizedReport }) {
  return (
    <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full border-collapse text-sm" aria-label="Unrealized gain and loss">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th scope="col" className={`${th} text-left`}>
              Type
            </th>
            <th scope="col" className={`${th} text-left`}>
              No.
            </th>
            <th scope="col" className={`${th} text-right`}>
              Open balance
            </th>
            <th scope="col" className={`${th} text-right`}>
              Booked ({r.home})
            </th>
            <th scope="col" className={`${th} text-right`}>
              Rate
            </th>
            <th scope="col" className={`${th} text-right`}>
              Revalued ({r.home})
            </th>
            <th scope="col" className={`${th} text-right`}>
              Gain or loss ({r.home})
            </th>
          </tr>
        </thead>
        <tbody>
          {r.items.map((i) => {
            const href = itemHref(i);
            return (
              <tr key={i.key} className="border-b border-border">
                <td className="px-3 py-1.5">{i.kindLabel}</td>
                <td className="px-3 py-1.5">
                  {href ? (
                    <InternalLink href={href} className="text-primary hover:underline">
                      {i.number || 'Open'}
                    </InternalLink>
                  ) : (
                    i.number
                  )}
                </td>
                <td className="px-3 py-1.5 text-right">
                  <Money>{`${formatMoney(i.foreignOpen)} ${i.currency}`}</Money>
                </td>
                <td className="px-3 py-1.5 text-right">
                  <Money>{formatMoney(i.bookedHome)}</Money>
                </td>
                <td className="num px-3 py-1.5 text-right">{i.rate}</td>
                <td className="px-3 py-1.5 text-right">
                  <Money>{formatMoney(i.revaluedHome)}</Money>
                </td>
                <td className="px-3 py-1.5 text-right">
                  <Money>{signed(i.gainLoss)}</Money>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-surface-2 font-semibold">
            <td colSpan={6} className="px-3 py-2">
              Total
            </td>
            <td className="px-3 py-2 text-right" data-testid="fx-unrealized-total">
              <Money>{signed(r.total)}</Money>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * A revaluation (or its void) posts journals: refresh the FX screens, reports, registers, account balances, the
 * journal list and the dashboard figures.
 */
export const REVALUATION_KEYS = [
  ['fx'],
  ['reports'],
  ['register'],
  ['accounts'],
  ['journals'],
  ['dashboard'],
] as const;
const invalidateAfterPosting = (queryClient: QueryClient) =>
  Promise.all(REVALUATION_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

function RevalueDialog({ report, onClose }: { report: UnrealizedReport; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<RevalueForm>(() => revalueFormFrom(report));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const checked = checkRevalueForm(form);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setFailure(null);
    setSaving(true);
    try {
      const run = await createRevaluation(checked.date, checked.rates);
      await invalidateAfterPosting(queryClient);
      toast(`Revaluation for ${formatDate(run.date)} posted (${signed(run.gainLoss)}).`);
      onClose();
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (o || saving ? null : onClose())}>
      <DialogContent
        title="Revalue foreign balances"
        description="Posts a journal entry that brings open foreign balances to these rates, and its reversal the next day."
        className="w-[min(520px,92vw)]"
        closeDisabled={saving}
      >
        <form
          noValidate
          aria-label="Revalue foreign balances"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Label htmlFor="fx-reval-date">Revaluation date</Label>
          <Input
            id="fx-reval-date"
            type="date"
            value={form.date}
            onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
          />
          {errors.date ? <p className="mt-1 text-sm text-danger">{errors.date}</p> : null}
          {form.date !== report.asOf ? (
            <p className="mt-1 text-xs text-muted">
              The rates below are the ones for {formatDate(report.asOf)}; check them for the new date.
            </p>
          ) : null}
          <div className="mt-3 space-y-3">
            {form.rates.map((r, idx) => (
              <div key={r.currency}>
                <Label htmlFor={`fx-reval-rate-${r.currency}`}>{`1 ${r.currency} = ? ${report.home}`}</Label>
                <Input
                  id={`fx-reval-rate-${r.currency}`}
                  inputMode="decimal"
                  value={r.text}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      rates: f.rates.map((x, j) => (j === idx ? { ...x, text: e.target.value } : x)),
                    }))
                  }
                />
                {errors[r.currency] ? <p className="mt-1 text-sm text-danger">{errors[r.currency]}</p> : null}
                {form.rates.length > 1 ? (
                  <button
                    type="button"
                    className="mt-1 text-xs text-primary hover:underline"
                    aria-label={`Leave ${r.currency} out of this revaluation`}
                    disabled={saving}
                    onClick={() => setForm((f) => ({ ...f, rates: f.rates.filter((_, j) => j !== idx) }))}
                  >
                    Leave {r.currency} out
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          {form.rates.length > 1 ? (
            <p className="mt-2 text-xs text-muted">A currency whose rate is left blank is not revalued.</p>
          ) : null}
          {errors.rates ? <p className="mt-1 text-sm text-danger">{errors.rates}</p> : null}
          {report.posted && form.date === report.asOf ? (
            <p className="mt-3 text-sm text-muted">
              The revaluation already posted for this date will be voided first.
            </p>
          ) : null}
          <div className="mt-3">
            <FormAlert>{failure}</FormAlert>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving}>
              {saving ? 'Posting…' : 'Post revaluation'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RevaluationHistory() {
  const locked = useWriteLock();
  const list = useQuery(fxRevalQ.revaluations());
  const [voiding, setVoiding] = useState<Revaluation | null>(null);
  return (
    <section aria-labelledby="fx-reval-history" className="mt-10">
      <h2 id="fx-reval-history" className="text-lg font-semibold">
        Revaluation history
      </h2>
      <div className="mt-3">
        {list.isError ? (
          <LoadError error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isPending ? (
          <Loading />
        ) : !list.data.length ? (
          <p className="text-sm text-muted">No revaluations yet.</p>
        ) : (
          <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full border-collapse text-sm" aria-label="Revaluations">
              <thead>
                <tr className="border-b border-border bg-surface-2">
                  <th scope="col" className={`${th} text-left`}>
                    Date
                  </th>
                  <th scope="col" className={`${th} text-left`}>
                    Reverses on
                  </th>
                  <th scope="col" className={`${th} text-left`}>
                    Rates
                  </th>
                  <th scope="col" className={`${th} text-right`}>
                    Gain or loss
                  </th>
                  <th scope="col" className={`${th} text-left`}>
                    Status
                  </th>
                  <th scope="col" className={`${th} text-right`}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((r) => (
                  <tr key={r.id} className="border-b border-border">
                    <td className="num px-3 py-1.5">{formatDate(r.date)}</td>
                    <td className="num px-3 py-1.5">{r.reversalDate ? formatDate(r.reversalDate) : ''}</td>
                    <td className="px-3 py-1.5">
                      {r.rates.map((x) => `${x.currency} ${x.rate}`).join(', ')}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <Money>{signed(r.gainLoss)}</Money>
                    </td>
                    <td className="px-3 py-1.5">
                      {r.status === 'voided' ? <Badge>Voided</Badge> : <Badge tone="positive">Posted</Badge>}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {r.status === 'posted' ? (
                        <button
                          hidden={locked}
                          type="button"
                          className="text-sm font-medium text-primary hover:underline"
                          aria-label={`Void revaluation of ${formatDate(r.date)}`}
                          onClick={() => setVoiding(r)}
                        >
                          Void
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {voiding ? <VoidRevaluationDialog run={voiding} onClose={() => setVoiding(null)} /> : null}
    </section>
  );
}

function VoidRevaluationDialog({ run, onClose }: { run: Revaluation; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const confirm = async () => {
    setSaving(true);
    setFailure(null);
    try {
      await voidRevaluation(run.id);
      await invalidateAfterPosting(queryClient);
      toast(`Revaluation for ${formatDate(run.date)} voided.`);
      onClose();
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (o || saving ? null : onClose())}>
      <DialogContent title="Void this revaluation?" className="w-[min(480px,92vw)]" closeDisabled={saving}>
        <p className="text-sm">
          The revaluation of {formatDate(run.date)} ({signed(run.gainLoss)}) and its reversal are taken back
          out of the books. The record stays in the history as Voided.
        </p>
        <div className="mt-3">
          <FormAlert>{failure}</FormAlert>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirm()} disabled={saving}>
            {saving ? 'Voiding…' : 'Void'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
