import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, HandCoins, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Dialog } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q, SALES_KEYS } from '@/data/queries';
import { ds } from '@/data/source';
import type { OpenInvoice, PaymentDetail } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { applyDateKey, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { autoApply, paymentProblems, paymentTotals, toggleRow, type Allocation } from './payment-allocation';
import { useInFlight } from '@/lib/use-in-flight';
import { OutstandingInvoicesGrid, type GridState } from './OutstandingInvoicesGrid';
import { PaymentTotalsPanel } from './PaymentTotalsPanel';
import { VoidPaymentDialog } from './VoidPaymentDialog';

const money = (cents: number) => formatMoney(cents);
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? 0) : 0);

/** Receive payment (spec 3.4): customer, amount received, outstanding invoices, amount to apply / credit. */
export function ReceivePaymentPage() {
  return <ReceivePaymentForm />;
}

/** M8 P6: a saved payment (`/payments/$id`) in the same form: change the amount or invoices applied, or void it. */
export function ReceivePaymentEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const detail = useQuery(paymentDetailQuery(id));
  if (detail.isError)
    return <LoadError className="mt-10" error={detail.error} onRetry={() => void detail.refetch()} />;
  if (!detail.data) return <Loading label="Loading payment…" />;
  return <ReceivePaymentForm key={`${id}:${detail.dataUpdatedAt}`} editing={detail.data} />;
}

export const paymentDetailQuery = (id: string) => ({
  queryKey: ['payments', 'detail', id],
  queryFn: () => ds().payment(id),
});

const entryTexts = (p: PaymentDetail) =>
  Object.fromEntries(p.entries.filter((e) => e.amount > 0).map((e) => [e.invoiceId, money(e.amount)]));

function ReceivePaymentForm({ editing }: { editing?: PaymentDetail }) {
  const search = useSearch({ strict: false }) as { customerId?: string; invoiceId?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const customers = useQuery(q.customers());
  const accounts = useQuery(q.depositAccounts());

  const can = useCan();
  const [customerId, setCustomerId] = useState(editing?.customerId ?? search.customerId ?? '');
  const [amountText, setAmountText] = useState(editing ? money(editing.amount) : '');
  const [paymentDate, setPaymentDate] = useState(editing?.paymentDate ?? todayIso());
  const [referenceNo, setReferenceNo] = useState(editing?.referenceNo ?? '');
  const [depositAccountId, setDepositAccountId] = useState(editing?.depositAccountId ?? '');
  const [memo, setMemo] = useState(editing?.memo ?? '');
  const [texts, setTexts] = useState<Record<string, string>>(editing ? entryTexts(editing) : {});
  const [voiding, setVoiding] = useState(false);
  const voided = Boolean(editing?.voided);
  const readOnly = voided || (editing ? !can('PaymentReceive', 'Edit') : false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [preselectInvoice, setPreselectInvoice] = useState(editing ? undefined : search.invoiceId);
  // A saved payment brings its own grid (applied invoices with this payment's part, then the other open ones).
  const open = useQuery({ ...q.openInvoices(customerId), enabled: !editing && Boolean(customerId) });
  const invoices = useMemo(() => editing?.invoices ?? open.data ?? [], [editing, open.data]);
  const gridState: GridState = !customerId
    ? { kind: 'no-customer' }
    : editing
      ? { kind: 'ready' }
      : open.isError
        ? { kind: 'error', error: open.error, onRetry: () => void open.refetch() }
        : open.isPending
          ? { kind: 'loading' }
          : { kind: 'ready' };

  // Default Deposit to = Undeposited Funds (QBO default), once accounts load.
  useEffect(() => {
    if (!depositAccountId && accounts.data?.length) setDepositAccountId(accounts.data[0]!.id);
  }, [accounts.data, depositAccountId]);

  // ?invoiceId= (Receive payment from an invoice row): tick that invoice and fill the amount.
  useEffect(() => {
    if (!preselectInvoice || !open.data) return;
    const inv = open.data.find((i) => i.id === preselectInvoice);
    if (inv) {
      setTexts({ [inv.id]: money(inv.balance) });
      setAmountText(money(inv.balance));
    }
    setPreselectInvoice(undefined);
  }, [open.data, preselectInvoice]);

  const alloc: Allocation = useMemo(
    () => Object.fromEntries(invoices.map((i) => [i.id, cents(texts[i.id] ?? '')])),
    [invoices, texts],
  );
  const amountReceived = cents(amountText);
  const totals = paymentTotals(amountReceived, alloc);
  const customer = customers.data?.find((c) => c.id === customerId);

  const setAlloc = (a: Allocation) =>
    setTexts(Object.fromEntries(Object.entries(a).map(([id, v]) => [id, v ? money(v) : ''])));

  const pickCustomer = (id: string) => {
    setCustomerId(id);
    setTexts({});
    setAmountText('');
    setErrors({});
  };

  // Entering Amount received applies it to the oldest invoices first.
  const onAmountBlur = () => {
    const c = parseMoney(amountText);
    if (c === null) return;
    setAmountText(money(c));
    setAlloc(autoApply(c, invoices));
  };

  // Ticking a row fills its open balance; Amount received grows to cover what is applied.
  const onToggle = (inv: OpenInvoice, checked: boolean) => {
    const next = toggleRow(alloc, inv, checked);
    setAlloc(next);
    const applied = paymentTotals(0, next).amountToApply;
    if (amountReceived < applied || !amountText.trim()) setAmountText(money(applied));
  };

  const clear = () => {
    setTexts({});
    setAmountText('');
    setReferenceNo('');
    setMemo('');
    setErrors({});
    setServerError(null);
  };

  const close = () => {
    if (window.history.length > 1) router.history.back();
    else void navigate({ to: '/customers' });
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!customerId) errs.customerId = 'Choose a customer';
    if (!paymentDate) errs.paymentDate = 'Enter the payment date';
    if (!depositAccountId) errs.depositAccountId = 'Choose an account to deposit to';
    if (amountText.trim() && parseMoney(amountText) === null) errs.amount = 'Enter an amount';
    for (const p of customerId ? paymentProblems(amountReceived, alloc, invoices) : [])
      errs[p.field] = errs[p.field] ? `${errs[p.field]} ${p.message}` : p.message;
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const input = {
        customerId,
        paymentDate,
        amount: amountReceived,
        referenceNo: referenceNo.trim(),
        depositAccountId,
        memo: memo.trim(),
        entries: invoices.map((i) => ({ invoiceId: i.id, amount: alloc[i.id] ?? 0 })),
      };
      const r = editing ? await ds().updatePayment(editing.id, input) : await ds().savePayment(input);
      await Promise.all(SALES_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      const credit =
        totals.amountToCredit > 0
          ? ` ${formatMoney(totals.amountToCredit, { symbol: true })} kept as credit.`
          : '';
      toast(
        `Payment ${r.paymentNo || editing?.paymentNo || ''} of ${formatMoney(amountReceived, { symbol: true })} saved.${credit}${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'close') close();
      else if (editing) void navigate({ to: '/receive-payment' });
      else {
        pickCustomer('');
        clear();
      }
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-new', () => void (!readOnly && save('new')), 1);
  useShortcutHandler('save-and-close', () => void (!readOnly && save('close')), 1);

  const voidPayment = async (reason: string) => {
    if (!editing) return;
    await ds().voidPayment(editing.id, reason);
    await Promise.all(
      [...SALES_KEYS, ['accounts'], ['deposit-accounts']].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
    toast(`Payment ${editing.paymentNo} voided.`);
  };
  useShortcutHandler('new-expense', close, 1);

  if (customers.isError || accounts.isError)
    return (
      <LoadError
        className="mt-10"
        error={customers.error ?? accounts.error}
        onRetry={() => {
          void customers.refetch();
          void accounts.refetch();
        }}
      />
    );
  if (!customers.data || !accounts.data) return <Loading label="Loading…" />;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Receive payment"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <HandCoins className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">
          {editing ? `Payment ${editing.paymentNo}`.trim() : 'Receive payment'}
        </h1>
        {voided ? <Badge tone="danger">Voided</Badge> : null}
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="w-72">
              <Label htmlFor="pay-customer">Customer</Label>
              {editing ? (
                // The engine refuses a customer change on a saved payment.
                <Input
                  id="pay-customer"
                  value={editing.customerName || customer?.displayName || ''}
                  readOnly
                />
              ) : (
                <Combobox
                  id="pay-customer"
                  ariaLabel="Customer"
                  placeholder="Choose a customer"
                  options={customers.data
                    .filter((c) => c.active || c.id === customerId)
                    .map((c) => ({ value: c.id, label: c.displayName, sub: c.company }))}
                  value={customerId}
                  onChange={pickCustomer}
                  invalid={Boolean(errors.customerId)}
                />
              )}
              {errors.customerId ? <p className="mt-1 text-xs text-danger">{errors.customerId}</p> : null}
              {customer?.email ? <p className="mt-1 text-xs text-muted">{customer.email}</p> : null}
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount received</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(amountReceived, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-5">
            <div>
              <Label htmlFor="pay-date">Payment date</Label>
              <Input
                id="pay-date"
                type="date"
                value={paymentDate}
                aria-invalid={Boolean(errors.paymentDate)}
                onChange={(e) => setPaymentDate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.ctrlKey || e.altKey || e.metaKey) return;
                  const next = applyDateKey(paymentDate, e.key);
                  if (next) {
                    e.preventDefault();
                    setPaymentDate(next);
                  }
                }}
              />
              {errors.paymentDate ? <p className="mt-1 text-xs text-danger">{errors.paymentDate}</p> : null}
            </div>
            <div>
              <Label htmlFor="pay-ref">Reference no.</Label>
              <Input id="pay-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="pay-deposit">Deposit to</Label>
              <Select
                id="pay-deposit"
                value={depositAccountId}
                aria-invalid={Boolean(errors.depositAccountId)}
                onChange={(e) => setDepositAccountId(e.target.value)}
              >
                {accounts.data.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
              {errors.depositAccountId ? (
                <p className="mt-1 text-xs text-danger">{errors.depositAccountId}</p>
              ) : null}
            </div>
            <div className="col-span-2 md:col-start-5 md:col-span-1">
              <Label htmlFor="pay-amount">Amount received</Label>
              <Input
                id="pay-amount"
                inputMode="decimal"
                className="num text-right"
                value={amountText}
                aria-invalid={Boolean(errors.amount)}
                onChange={(e) => setAmountText(e.target.value)}
                onBlur={onAmountBlur}
              />
              {errors.amount ? <p className="mt-1 text-xs text-danger">{errors.amount}</p> : null}
            </div>
          </div>

          <OutstandingInvoicesGrid
            state={gridState}
            invoices={invoices}
            alloc={alloc}
            texts={texts}
            onTextsChange={setTexts}
            onToggle={onToggle}
            readOnly={readOnly}
          />
          {errors.entries ? <p className="mt-1 text-xs text-danger">{errors.entries}</p> : null}

          <div className="mt-6 grid gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="pay-memo">Memo</Label>
              <Textarea id="pay-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <PaymentTotalsPanel totals={totals} />
            </div>
          </div>
        </div>
      </div>

      <div className="flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        {readOnly ? null : (
          <Button variant="footer" onClick={clear}>
            Clear payment
          </Button>
        )}
        {editing && !voided && can('PaymentReceive', 'Delete') ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="footer">
                More <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => setVoiding(true)}>Void</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {readOnly ? null : (
          <div className="ml-auto flex gap-2">
            <Button variant="footer" onClick={() => void save('new')} disabled={saving}>
              Save and new
            </Button>
            <Button variant="footer-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save and close'}
            </Button>
          </div>
        )}
      </div>
      {editing ? (
        <Dialog open={voiding} onOpenChange={setVoiding}>
          {voiding ? (
            <VoidPaymentDialog
              title={`Void payment ${editing.paymentNo}?`.replace(' ?', '?')}
              description={`${formatMoney(editing.amount, { symbol: true })} from ${editing.customerName}`}
              appliesTo="invoices"
              onVoid={voidPayment}
              onDone={() => setVoiding(false)}
            />
          ) : null}
        </Dialog>
      ) : null}
    </form>
  );
}
