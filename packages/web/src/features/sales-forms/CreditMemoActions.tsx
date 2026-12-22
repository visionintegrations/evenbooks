/**
 * P4d credit memo actions (design/p4-credits-paid-at-sale.md, "Credit memo"): apply the credit to open invoices,
 * give a refund out of it, and the "Applied to" history where an application is removed (unapplied) or a refund
 * voided. Applying is a non-posting link; a refund posts and is voided, never deleted.
 */
import { forwardRef, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { VoidTxnDialog } from '@/components/VoidTxnDialog';
import { q, SALES_KEYS } from '@/data/queries';
import { newIdempotencyKey, sfs, type CreditMemo, type CreditRefund } from '@/data/sales-forms';
import { SALES_FORM_KEYS, sfq } from '@/data/sales-forms-queries';
import type { Account } from '@/data/types';
import { DateField } from '@/features/invoices/InvoiceFormPage';
import { autoApply } from '@/features/payments/payment-allocation';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useInFlight } from '@/lib/use-in-flight';
import { applyCreditProblems, creditRefundProblems } from './sales-form-logic';

const money = (c: number) => formatMoney(c, { symbol: true });
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? NaN) : 0);

function useInvalidateCredits() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [...SALES_FORM_KEYS, ...SALES_KEYS].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

/** "Apply to invoices": the customer's open invoices, amounts filled oldest first up to the credit left. */
export function ApplyCreditDialog({
  open,
  memo,
  onClose,
}: {
  open: boolean;
  memo: CreditMemo;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent title="Apply credit to invoices" className="w-[min(640px,94vw)]">
        {open ? <ApplyCreditBody memo={memo} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ApplyCreditBody({ memo, onClose }: { memo: CreditMemo; onClose: () => void }) {
  const invoices = useQuery(q.openInvoices(memo.customerId));
  const [texts, setTexts] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const invalidate = useInvalidateCredits();
  const inFlight = useInFlight();

  const list = useMemo(() => invoices.data ?? [], [invoices.data]);
  // Default: the credit left, spread over the oldest invoices first.
  const shown =
    texts ??
    Object.fromEntries(
      Object.entries(autoApply(memo.remaining, list)).map(([id, c]) => [id, c ? formatMoney(c) : '']),
    );
  const alloc = Object.fromEntries(list.map((i) => [i.id, cents(shown[i.id] ?? '')]));
  const total = Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);

  const save = inFlight(async () => {
    setError(null);
    const bad = list.find((i) => Number.isNaN(alloc[i.id]));
    const problems = bad
      ? [`Enter a valid amount for invoice ${bad.invoiceNo}.`]
      : applyCreditProblems(memo.remaining, alloc, list);
    if (problems.length) return setError(problems.join(' '));
    setBusy(true);
    try {
      await sfs().applyCreditMemo(
        memo.id,
        list.filter((i) => alloc[i.id]! > 0).map((i) => ({ invoiceId: i.id, amount: alloc[i.id]! })),
        newIdempotencyKey(),
      );
      await invalidate();
      toast(`${money(total)} of credit memo ${memo.number} applied.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  if (invoices.isError) return <LoadError error={invoices.error} onRetry={() => void invoices.refetch()} />;
  if (!invoices.data) return <Loading label="Loading open invoices…" />;
  return (
    <>
      <p className="text-sm">
        Credit left on this memo: <span className="num font-semibold">{money(memo.remaining)}</span>
      </p>
      <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-md border border-border">
        <table className="w-full text-sm" aria-label="Open invoices">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase text-muted">
              <th className="px-2 py-2">Invoice</th>
              <th className="px-2">Due date</th>
              <th className="px-2 text-right">Open balance</th>
              <th className="w-36 px-2 text-right">Amount to apply</th>
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-5 text-center text-muted">
                  This customer has no open invoices to apply the credit to.
                </td>
              </tr>
            ) : (
              list.map((inv) => (
                <tr key={inv.id} className="border-b border-border last:border-b-0">
                  <td className="px-2 py-1.5">Invoice # {inv.invoiceNo}</td>
                  <td className="num px-2">{formatDate(inv.dueDate)}</td>
                  <td className="num px-2 text-right">{formatMoney(inv.balance)}</td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Credit for invoice ${inv.invoiceNo}`}
                      inputMode="decimal"
                      className="num h-8 text-right"
                      value={shown[inv.id] ?? ''}
                      onChange={(e) => setTexts({ ...shown, [inv.id]: e.target.value })}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-right text-sm">
        Total to apply <span className="num font-semibold">{money(total)}</span>
      </p>
      <div className="mt-2">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || list.length === 0} onClick={() => void save()}>
          {busy ? 'Applying…' : 'Apply'}
        </Button>
      </div>
    </>
  );
}

/** "Give a refund": money paid back out of a bank, cash or credit card account, up to the credit left. */
export function CreditRefundDialog({
  open,
  memo,
  accounts,
  onClose,
}: {
  open: boolean;
  memo: CreditMemo;
  /** Refund from choices (bank, cash, credit card; never Undeposited Funds, D6). */
  accounts: Account[];
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent title="Refund this credit" className="w-[min(480px,92vw)]">
        {open ? <CreditRefundBody memo={memo} accounts={accounts} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CreditRefundBody({
  memo,
  accounts,
  onClose,
}: {
  memo: CreditMemo;
  accounts: Account[];
  onClose: () => void;
}) {
  const [accountId, setAccountId] = useState(() =>
    defaultMoneyAccount(
      accounts.filter((a) => a.accountType === 'bank'),
      'credit-memo-refund',
    ),
  );
  const [date, setDate] = useState(todayIso());
  const [amountText, setAmountText] = useState(formatMoney(memo.remaining));
  const [referenceNo, setReferenceNo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const invalidate = useInvalidateCredits();
  const inFlight = useInFlight();

  const save = inFlight(async () => {
    setError(null);
    const amount = parseMoney(amountText);
    const problems = creditRefundProblems(memo.remaining, amount, accountId, date);
    if (problems.length) return setError(problems.join(' '));
    setBusy(true);
    try {
      await sfs().refundCreditMemo(
        memo.id,
        {
          accountId,
          date,
          amount: amount!,
          referenceNo,
          description: `Refund of credit memo ${memo.number}`.trim(),
        },
        newIdempotencyKey(),
      );
      rememberAccount('credit-memo-refund', accountId);
      await invalidate();
      toast(`Refund of ${money(amount!)} recorded.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  return (
    <>
      <p className="text-sm">
        Credit left on this memo: <span className="num font-semibold">{money(memo.remaining)}</span>
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Label htmlFor="cr-account">Refund from</Label>
          <Select id="cr-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Choose an account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="cr-date">Refund date</Label>
          <DateField id="cr-date" value={date} onChange={setDate} />
        </div>
        <div>
          <Label htmlFor="cr-amount">Amount</Label>
          <Input
            id="cr-amount"
            inputMode="decimal"
            className="num text-right"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
          />
        </div>
        <div className="col-span-2">
          <Label htmlFor="cr-ref">Reference no.</Label>
          <Input
            id="cr-ref"
            maxLength={255}
            value={referenceNo}
            onChange={(e) => setReferenceNo(e.target.value)}
          />
        </div>
      </div>
      <div className="mt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Record refund'}
        </Button>
      </div>
    </>
  );
}

/**
 * "Applied to" history of a saved credit memo: invoices (Remove unapplies) and refunds (Void). The credit memo can
 * only be voided once both lists are empty or voided, so this is where the Void dialog's action leads.
 */
export const CreditActivity = forwardRef<
  HTMLElement,
  { memo: CreditMemo; canEdit: boolean; canVoidRefund: boolean }
>(function CreditActivity({ memo, canEdit, canVoidRefund }, ref) {
  const activity = useQuery(sfq.creditMemoActivity(memo.id));
  const toast = useToast();
  const invalidate = useInvalidateCredits();
  const inFlight = useInFlight();
  const [error, setError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<CreditRefund | null>(null);

  const remove = inFlight(async (applicationId: string, invoiceNo: string) => {
    setError(null);
    try {
      await sfs().removeCreditApplication(applicationId);
      await invalidate();
      toast(`Credit removed from invoice ${invoiceNo}.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  const live = activity.data?.refunds.filter((r) => !r.voided) ?? [];
  return (
    <section ref={ref} tabIndex={-1} aria-label="Applied to" className="mt-6 outline-none">
      <h2 className="text-base font-semibold">Applied to</h2>
      {activity.isError ? (
        <LoadError error={activity.error} onRetry={() => void activity.refetch()} />
      ) : !activity.data ? (
        <Loading label="Loading…" />
      ) : activity.data.applied.length === 0 && activity.data.refunds.length === 0 ? (
        <p className="mt-1 text-sm text-muted">This credit hasn’t been applied or refunded yet.</p>
      ) : (
        <table className="mt-2 w-full text-sm" aria-label="Credit applied to">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
              <th className="py-2">Transaction</th>
              <th className="py-2">Details</th>
              <th className="py-2 text-right">Amount</th>
              <th className="w-28 py-2" />
            </tr>
          </thead>
          <tbody>
            {activity.data.applied.map((a) => (
              <tr key={`a-${a.id}`} className="border-b border-border">
                <td className="py-2">Invoice # {a.invoiceNo}</td>
                <td className="py-2 text-muted">Credit applied</td>
                <td className="num py-2 text-right">{money(a.amount)}</td>
                <td className="py-1 text-right">
                  {canEdit ? (
                    <Button
                      size="sm"
                      aria-label={`Remove credit from invoice ${a.invoiceNo}`}
                      onClick={() => void remove(a.id, a.invoiceNo)}
                    >
                      Remove
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
            {activity.data.refunds.map((r) => (
              <tr key={`r-${r.id}`} className="border-b border-border">
                <td className="py-2">Refund {formatDate(r.date)}</td>
                <td className="py-2 text-muted">
                  {r.accountName}
                  {r.referenceNo ? ` · Ref ${r.referenceNo}` : ''}
                  {r.voided ? ' · Voided' : ''}
                </td>
                <td className="num py-2 text-right">{money(r.voided ? 0 : r.amount)}</td>
                <td className="py-1 text-right">
                  {!r.voided && canVoidRefund ? (
                    <Button
                      size="sm"
                      aria-label={`Void refund of ${money(r.amount)}`}
                      onClick={() => setVoiding(r)}
                    >
                      Void
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-2">
        <FormAlert>{error}</FormAlert>
      </div>
      {live.length || voiding ? (
        <VoidTxnDialog
          open={Boolean(voiding)}
          what="refund"
          effect="The money goes back into the account it was paid from, and the credit is free to use again."
          onClose={() => setVoiding(null)}
          onVoid={(reason) => sfs().voidCreditRefund(voiding!.id, reason)}
          onVoided={() => {
            setVoiding(null);
            toast('The refund is voided.');
            void invalidate();
          }}
        />
      ) : null}
    </section>
  );
});
