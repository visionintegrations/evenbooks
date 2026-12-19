import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Info, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { JOURNAL_KEYS, q } from '@/data/queries';
import type { Account } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { OpeningBalancesError } from '@/data/engine/openingBalances';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import { blankRows, type JournalRow } from '@/features/journal/journal-lines';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { BalancesGrid } from './BalancesGrid';
import { ForceConfirmDialog } from './ForceConfirmDialog';
import { ReviewStep } from './ReviewStep';
import {
  blockingErrors,
  defaultConversionDate,
  findObeAccount,
  forceReasons,
  lineRowIndexes,
  onOrBeforeClosing,
  openingProblems,
  rowsFromOpeningJournal,
  toOpeningLines,
} from './opening-balances-logic';
import { OB_KEY, obq, obs } from './queries';
import type { ClosingOverride, OpeningPostResult, OpeningPreview } from './types';
import { useOpeningBalanceAccess } from './use-opening-balance-access';
import { AppName } from '@/components/brand/AppName';

const STEPS = ['Date', 'Balances', 'Review', 'Done'] as const;
type Step = 1 | 2 | 3 | 4;

const money = (c: number) => formatMoney(c, { symbol: true });

/** `/migration/opening-balances`: balance-sheet balances as of the conversion date, posted as one journal. */
export function OpeningBalancesPage() {
  const access = useOpeningBalanceAccess();
  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">Opening balances</h1>
      {access === 'loading' ? (
        <Loading label="Loading…" />
      ) : access === 'denied' ? (
        <div role="alert" className="mt-6 rounded-md border border-border bg-surface px-6 py-10 text-center">
          <Lock className="mx-auto size-6 text-muted" aria-hidden />
          <p className="mt-2 font-medium">You need permission to create and edit journal entries</p>
          <p className="mt-1 text-sm text-muted">
            Opening balances are posted as a journal entry. Ask a company admin to give your role that access.
          </p>
        </div>
      ) : (
        <WizardLoader />
      )}
    </div>
  );
}

interface Initial {
  date: string;
  rows: JournalRow[];
  existingId: string | null;
}

function WizardLoader() {
  const [probeDate] = useState(() => defaultConversionDate());
  const accounts = useQuery(q.accounts());
  const closing = useQuery(obq.closingDate());
  const probe = useQuery(obq.probe(probeDate));
  const existingId = probe.data?.journalId ?? null;
  const existing = useQuery({ ...obq.journal(existingId ?? ''), enabled: Boolean(existingId) });

  const error = accounts.error ?? probe.error ?? existing.error;
  if (error)
    return (
      <LoadError
        className="mt-6"
        error={error}
        onRetry={() => {
          void accounts.refetch();
          void probe.refetch();
          if (existingId) void existing.refetch();
        }}
      />
    );
  // An engine without A1 (or a failed read) just means no closing-date warning.
  if (!accounts.data || !probe.data || (existingId && !existing.data) || closing.isPending)
    return <Loading label="Loading…" />;
  const known = new Set(accounts.data.map((a) => a.id));
  const initial: Initial = existing.data
    ? {
        date: existing.data.date,
        rows: rowsFromOpeningJournal(existing.data.lines.filter((l) => known.has(l.accountId))),
        existingId,
      }
    : { date: probeDate, rows: blankRows(), existingId: null };
  return (
    <Wizard
      key={existingId ?? 'new'}
      initial={initial}
      accounts={accounts.data}
      closingDate={closing.data?.closingDate ?? null}
    />
  );
}

function StepBar({ step }: { step: Step }) {
  return (
    <ol className="mt-4 flex flex-wrap items-center gap-2 text-sm" aria-label="Steps">
      {STEPS.map((label, i) => {
        const n = (i + 1) as Step;
        const state = n < step ? 'done' : n === step ? 'current' : 'todo';
        return (
          <li
            key={label}
            className="flex items-center gap-2"
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span
              className={cn(
                'inline-flex size-6 items-center justify-center rounded-full border text-xs font-semibold',
                state === 'current' && 'border-primary bg-primary text-primary-fg',
                state === 'done' && 'border-primary text-primary',
                state === 'todo' && 'border-border-strong text-muted',
              )}
            >
              {state === 'done' ? <Check className="size-3.5" aria-hidden /> : n}
            </span>
            <span className={cn(state === 'current' ? 'font-semibold' : 'text-muted')}>{label}</span>
            {n < 4 ? <span className="mx-1 h-px w-8 bg-border-strong" aria-hidden /> : null}
          </li>
        );
      })}
    </ol>
  );
}

type ClosingPrompt = { kind: 'warn' } | { kind: 'password'; error: string | null };

function Wizard({
  initial,
  accounts,
  closingDate,
}: {
  initial: Initial;
  accounts: Account[];
  closingDate: string | null;
}) {
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const [step, setStep] = useState<Step>(1);
  const [date, setDate] = useState(initial.date);
  const [dateError, setDateError] = useState<string | null>(null);
  const [rows, setRowsState] = useState<JournalRow[]>(initial.rows);
  const [showProblems, setShowProblems] = useState(false);
  const [highlightRow, setHighlightRow] = useState<number | null>(null);
  const [preview, setPreview] = useState<OpeningPreview | null>(null);
  const [reviewError, setReviewError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [forceOpen, setForceOpen] = useState(false);
  const [lastForce, setLastForce] = useState(false);
  const [closingPrompt, setClosingPrompt] = useState<ClosingPrompt | null>(null);
  const [password, setPassword] = useState('');
  const [result, setResult] = useState<OpeningPostResult | null>(null);

  const obe = useMemo(() => findObeAccount(accounts), [accounts]);
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const refs = useMemo(
    () => ({
      accountType: (id: string) => byId.get(id)?.accountType,
      accountName: (id: string) => byId.get(id)?.name,
      obeId: obe?.id,
    }),
    [byId, obe],
  );
  const problems = openingProblems(rows, refs);
  const tbUnbalanced = problems.some((p) => p.row === null && p.message.startsWith('Out of balance'));
  const setRows = (fn: (rows: JournalRow[]) => JournalRow[]) => {
    setRowsState(fn);
    setHighlightRow(null);
  };
  const replacing = Boolean(initial.existingId);
  const input = () => ({ conversionDate: date, lines: toOpeningLines(rows) });

  const toDateStep = (message: string) => {
    setDateError(message);
    setStep(1);
  };

  const review = async () => {
    setStep(3);
    setPreview(null);
    setReviewError(null);
    setPostError(null);
    try {
      setPreview(await obs().dryRun(input()));
    } catch (err) {
      if (err instanceof OpeningBalancesError && err.code === 'CONVERSION_DATE_INVALID')
        toDateStep('Enter a valid date');
      else setReviewError(err);
    }
  };

  const post = async (force: boolean, override: ClosingOverride = {}) => {
    setBusy(true);
    setPostError(null);
    setLastForce(force);
    try {
      const r = await obs().post({ ...input(), force }, override);
      setResult(r);
      setForceOpen(false);
      setClosingPrompt(null);
      setPassword('');
      setStep(4);
      // The wizard's own probe is only marked stale: refetching it now would re-key the wizard back to step 1.
      void queryClient.invalidateQueries({ queryKey: [...OB_KEY], refetchType: 'none' });
      await Promise.all(JOURNAL_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    } catch (err) {
      setForceOpen(false);
      if (!(err instanceof OpeningBalancesError)) {
        setPostError(errorMessage(err));
        return;
      }
      if (err.preview) setPreview(err.preview);
      switch (err.code) {
        case 'CLOSING_DATE_WARNING':
          setClosingPrompt({ kind: 'warn' });
          break;
        case 'CLOSING_DATE_PASSWORD_REQUIRED':
          setClosingPrompt({ kind: 'password', error: null });
          break;
        case 'CLOSING_DATE_PASSWORD_INVALID':
          setClosingPrompt({ kind: 'password', error: 'That password is not right.' });
          break;
        case 'TRANSACTIONS_DATE_LOCKED':
          setClosingPrompt(null);
          setPostError(
            'The books are locked for this date. Pick a later conversion date, or change the lock in Settings first.',
          );
          break;
        case 'CONVERSION_DATE_AFTER_TRANSACTIONS':
          // Transactions dated on or before the conversion date appeared after the review.
          setForceOpen(true);
          break;
        case 'CONVERSION_DATE_INVALID':
          toDateStep('Enter a valid date');
          break;
        default:
          setClosingPrompt(null);
          setPostError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    if (step === 1) {
      if (!date) return setDateError('Enter the opening balance date');
      setDateError(null);
      setStep(2);
    } else if (step === 2) {
      setShowProblems(true);
      if (problems.length) return;
      void review();
    }
  };

  const fixRow = (row: number | null) => {
    setHighlightRow(row);
    setShowProblems(true);
    setStep(2);
  };

  const onPost = () => {
    if (!preview) return;
    if (forceReasons(preview).any) setForceOpen(true);
    else void post(false);
  };

  const reasons = preview ? forceReasons(preview) : null;
  const blocked = !preview || blockingErrors(preview).length > 0;
  const closingWarn = onOrBeforeClosing(date, closingDate);

  return (
    <div>
      {sample ? (
        <Badge tone="warning" className="mt-2">
          Sample data
        </Badge>
      ) : null}
      <StepBar step={step} />

      {replacing && step < 4 ? (
        <div
          role="status"
          className="mt-4 flex gap-3 rounded-md border border-info/40 bg-info-soft p-3 text-sm"
        >
          <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
          <p>
            Opening balances were already posted (journal #OPENING-BALANCE). Posting again replaces that
            entry; the balances below are the ones posted.
          </p>
        </div>
      ) : null}

      <div className="mt-5">
        {step === 1 ? (
          <section className="max-w-lg">
            <Label htmlFor="ob-date">Opening balances as of</Label>
            <DateField
              id="ob-date"
              value={date}
              invalid={Boolean(dateError)}
              onChange={(d) => {
                setDate(d);
                setDateError(null);
              }}
            />
            <FieldError>{dateError ?? undefined}</FieldError>
            <p className="mt-2 text-sm text-muted">
              Use the last day of your books in QuickBooks. The balances you enter are what each account held
              at the end of that day; anything that happens after it you record here in <AppName />.
            </p>
            {closingWarn ? (
              <p role="alert" className="mt-3 flex gap-2 rounded-md bg-warning-soft p-3 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                The books are closed through {formatDate(closingDate!)}. Posting on this date will ask you to
                confirm, or to enter the closing date password.
              </p>
            ) : null}
          </section>
        ) : null}

        {step === 2 ? (
          <section>
            <p className="mb-3 text-sm text-muted">
              Enter each balance-sheet account’s balance on {formatDate(date)}: assets as debits, liabilities
              and equity as credits. Leave out income and expense accounts.
            </p>
            <BalancesGrid
              rows={rows}
              onRows={setRows}
              accounts={accounts}
              obeId={obe?.id}
              problems={showProblems ? problems : []}
              highlightRow={highlightRow}
            />
            {showProblems && problems.some((p) => p.row === null) ? (
              <div className="mt-2">
                <FormAlert>
                  {problems
                    .filter((p) => p.row === null)
                    .map((p) => p.message)
                    .join('. ')}
                </FormAlert>
              </div>
            ) : null}
          </section>
        ) : null}

        {step === 3 ? (
          reviewError ? (
            <LoadError error={reviewError} onRetry={() => void review()} />
          ) : !preview ? (
            <Loading label="Checking your opening balances…" />
          ) : (
            <>
              <ReviewStep preview={preview} rowOfLine={lineRowIndexes(rows)} onFixRow={fixRow} />
              {postError ? (
                <div className="mt-4">
                  <FormAlert>{postError}</FormAlert>
                </div>
              ) : null}
            </>
          )
        ) : null}

        {step === 4 && result ? (
          <section className="rounded-md border border-border bg-surface p-6">
            <p className="flex items-center gap-2 text-lg font-semibold">
              <Check className="size-5 text-positive" aria-hidden /> Opening balances posted
            </p>
            <dl className="mt-3 grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
              <dt>Journal no.</dt>
              <dd>OPENING-BALANCE</dd>
              <dt>Date</dt>
              <dd>{formatDate(result.conversionDate)}</dd>
              <dt>Opening Balance Equity</dt>
              <dd className="num text-right" data-testid="ob-done-obe">
                {result.openingBalanceEquity >= 0
                  ? `${money(result.openingBalanceEquity)} credit`
                  : `${money(-result.openingBalanceEquity)} debit`}
              </dd>
            </dl>
            {sample ? (
              <p className="mt-3 text-sm text-muted">Sample data: nothing was sent to the server.</p>
            ) : null}
            <div className="mt-5 flex flex-wrap gap-3">
              {sample ? null : (
                <Link
                  to="/journal-entries/$id"
                  params={{ id: result.journalId }}
                  className="text-sm font-medium text-primary hover:underline"
                >
                  View journal entry
                </Link>
              )}
              <Link to="/reports" className="text-sm font-medium text-primary hover:underline">
                Reports (Balance Sheet)
              </Link>
              <a href="/migration" className="text-sm font-medium text-primary hover:underline">
                Back to Import data
              </a>
            </div>
          </section>
        ) : null}
      </div>

      {step < 4 ? (
        <div className="mt-6 flex items-center gap-2 border-t border-border pt-4">
          {step > 1 ? (
            <Button disabled={busy} onClick={() => setStep((s) => (s - 1) as Step)}>
              Back
            </Button>
          ) : null}
          <div className="ml-auto flex gap-2">
            {step < 3 ? (
              <Button variant="cta" onClick={next} disabled={step === 2 && tbUnbalanced}>
                Next
              </Button>
            ) : (
              <Button variant="cta" onClick={onPost} disabled={blocked || busy}>
                {busy ? 'Posting…' : replacing ? 'Replace opening balances' : 'Post opening balances'}
              </Button>
            )}
          </div>
        </div>
      ) : null}

      <ForceConfirmDialog
        open={forceOpen}
        onOpenChange={setForceOpen}
        conversionDate={date}
        conflicts={preview?.conflicts ?? null}
        arAp={Boolean(reasons?.arAp)}
        busy={busy}
        onConfirm={() => void post(true)}
      />

      <Dialog open={closingPrompt !== null} onOpenChange={(o) => (o ? null : setClosingPrompt(null))}>
        {closingPrompt?.kind === 'warn' ? (
          <DialogContent title="The books are closed for this date">
            <p className="text-sm">
              {formatDate(date)} is on or before the closing date. Post the opening balances there anyway?
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button onClick={() => setClosingPrompt(null)}>Cancel</Button>
              <Button
                variant="cta"
                disabled={busy}
                onClick={() => void post(lastForce, { acknowledge: true })}
              >
                Post anyway
              </Button>
            </div>
          </DialogContent>
        ) : closingPrompt?.kind === 'password' ? (
          <DialogContent title="Closing date password">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void post(lastForce, { password });
              }}
            >
              <p className="text-sm">
                {formatDate(date)} is on or before the closing date. Enter the closing date password to post.
              </p>
              <Label htmlFor="ob-closing-password" className="mt-3 block">
                Password
              </Label>
              <Input
                id="ob-closing-password"
                type="password"
                autoComplete="off"
                value={password}
                aria-invalid={Boolean(closingPrompt.error) || undefined}
                onChange={(e) => setPassword(e.target.value)}
              />
              <FieldError>{closingPrompt.error ?? undefined}</FieldError>
              <div className="mt-5 flex justify-end gap-2">
                <Button onClick={() => setClosingPrompt(null)}>Cancel</Button>
                <Button variant="cta" type="submit" disabled={busy || !password}>
                  Post
                </Button>
              </div>
            </form>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
