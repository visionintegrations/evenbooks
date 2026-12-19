import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q, SALES_KEYS } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account, InvoiceDetail } from '@/data/types';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useInFlight } from '@/lib/use-in-flight';

/**
 * M8 P9b (G22): write off an invoice's open balance as bad debt. The engine posts one balanced entry (debit the
 * chosen expense account, credit A/R) dated on the write-off date; cancelling keeps that entry and reverses it.
 */

/** Account types whose root type is expense (the engine refuses any other account). */
export const WRITE_OFF_ACCOUNT_TYPES = ['expense', 'other-expense', 'cost-of-goods-sold'];

/** Keys a write-off or its cancellation changes: invoice balances, customer balances and account balances. */
const writeOffKeys = () => [...SALES_KEYS, ['accounts']];

export function writeOffAccounts(accounts: Account[]): Account[] {
  return accounts
    .filter((a) => a.active && WRITE_OFF_ACCOUNT_TYPES.includes(a.accountType))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The account to preselect: an active expense account named "Bad debt" (or "Bad debts"), if there is one. */
export function defaultWriteOffAccount(accounts: Account[]): string {
  const hit = writeOffAccounts(accounts).find((a) => /^bad debts?$/i.test(a.name.trim()));
  return hit?.id ?? '';
}

/** Why the write-off date can't be used, or null. */
export function writeOffDateProblem(
  date: string,
  invoiceDate: string,
  closingDate: string | null | undefined,
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Enter the write-off date.';
  if (date < invoiceDate) return 'The write-off date can’t be before the invoice date.';
  if (closingDate && date <= closingDate)
    return `The books are closed through ${closingDate}. Pick a date after that.`;
  return null;
}

/** Can this invoice be written off now? Open or partly paid, saved, and not already written off. */
export function canWriteOff(invoice: InvoiceDetail | undefined): boolean {
  return Boolean(invoice && invoice.delivered && !invoice.writtenOff && invoice.balance > 0);
}

export function WriteOffDialog({ invoice, onDone }: { invoice: InvoiceDetail; onDone: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const accountsQ = useQuery(q.accounts());
  const closing = useQuery(q.closingDate());
  const options = writeOffAccounts(accountsQ.data ?? []);
  const [date, setDate] = useState(() => {
    const today = todayIso();
    return today < invoice.invoiceDate ? invoice.invoiceDate : today;
  });
  const [picked, setPicked] = useState<string | null>(null);
  const accountId = picked ?? defaultWriteOffAccount(accountsQ.data ?? []);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();

  const submit = inFlight(async () => {
    setError(null);
    const problem = writeOffDateProblem(date, invoice.invoiceDate, closing.data?.closingDate);
    if (problem) return setError(problem);
    if (!accountId) return setError('Choose the expense account to write the balance off to.');
    setSaving(true);
    try {
      await ds().writeOffInvoice(invoice.id, { date, expenseAccountId: accountId, reason });
      await Promise.all(writeOffKeys().map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Invoice ${invoice.invoiceNo} written off (${formatMoney(invoice.balance, { symbol: true })}).`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title="Write off invoice"
      description={`Moves the open balance of invoice ${invoice.invoiceNo} to an expense account as bad debt.`}
    >
      <p className="text-sm">
        Amount to write off{' '}
        <span className="num font-semibold" data-testid="writeoff-amount">
          {formatMoney(invoice.balance, { symbol: true })}
        </span>
        . The customer no longer owes it, and you can cancel the write-off later.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3">
        <div>
          <Label htmlFor="writeoff-date">Write-off date</Label>
          <Input id="writeoff-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="writeoff-account">Expense account</Label>
          <Select id="writeoff-account" value={accountId} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose an account</option>
            {options.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code ? `${a.code} ${a.name}` : a.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="writeoff-reason">Reason (optional)</Label>
          <Textarea
            id="writeoff-reason"
            value={reason}
            maxLength={500}
            rows={2}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </div>
      <div className="mt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" disabled={saving} onClick={() => void submit()}>
          Write off
        </Button>
      </div>
    </DialogContent>
  );
}

/** Cancels the write-off after a confirmation. Returns the handler for the More menu. */
export function useCancelWriteOff(invoice: InvoiceDetail | undefined) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const inFlight = useInFlight();
  return inFlight(async () => {
    if (!invoice?.writtenOff) return;
    if (
      !window.confirm(
        `Cancel the write-off of ${formatMoney(invoice.writtenOff.amount, { symbol: true })}? ` +
          'The balance becomes due again and the write-off entry is reversed on its date.',
      )
    )
      return;
    try {
      await ds().cancelInvoiceWriteOff(invoice.id);
      await Promise.all(writeOffKeys().map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(`Write-off cancelled. Invoice ${invoice.invoiceNo} is open again.`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  });
}
