import { moneyIn, type RealizedGainLoss } from '@/lib/fx';
import {
  ForeignCurrencyFields,
  GainLossHint,
  useDocumentFx,
  usePaymentFxPreview,
} from '@/components/ForeignCurrencyFields';
import { fxQ } from '@/data/fx-queries';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { newIdempotencyKey, sfs, type OpenCredit } from '@/data/sales-forms';
import { SALES_FORM_KEYS, sfq } from '@/data/sales-forms-queries';
import type { FxOpenDocument, FxPaymentPreviewRequest, OpenInvoice, PaymentDetail } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { applyDateKey, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import {
  allocateCredits,
  autoApply,
  creditKey,
  creditProblems,
  creditToUse,
  paymentProblems,
  paymentTotals,
  toggleRow,
  type Allocation,
} from './payment-allocation';
import { CreditsGrid } from './CreditsGrid';
import { useInFlight } from '@/lib/use-in-flight';
import { OutstandingInvoicesGrid, type GridState } from './OutstandingInvoicesGrid';
import { PaymentTotalsPanel } from './PaymentTotalsPanel';
import { VoidPaymentDialog } from './VoidPaymentDialog';

const money = (cents: number) => formatMoney(cents);
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? 0) : 0);

/**
 * Receive payment (spec 3.4): customer, amount received, outstanding invoices, amount to apply / credit. P4d: a new
 * payment also lists the customer's credits; used credits save with the payment in one engine call (D5).
 */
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

/** fx-3b: an open invoice from `/api/ob/fx/payments/received/open-invoices` as a grid row (with its home balance). */
export const openInvoiceFromFx = (d: FxOpenDocument): OpenInvoice => ({
  id: d.id,
  invoiceNo: d.number,
  invoiceDate: d.date,
  dueDate: d.dueDate,
  total: d.total,
  balance: d.due,
  balanceHome: d.dueHome,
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
  const [creditTexts, setCreditTexts] = useState<Record<string, string>>({});
  const [voiding, setVoiding] = useState(false);
  const voided = Boolean(editing?.voided);
  // Fail closed: when the void status couldn't be read, the payment may be voided, so it opens read-only.
  const voidUnknown = Boolean(editing?.voidUnknown);
  const readOnly = voided || voidUnknown || (editing ? !can('PaymentReceive', 'Edit') : false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [preselectInvoice, setPreselectInvoice] = useState(editing ? undefined : search.invoiceId);
  const customer = customers.data?.find((c) => c.id === customerId);
  // fx-3b: with multi-currency on, the open invoices come from the engine's FX list for the customer's currency
  // (with each one's home balance); off (or when the setting can't be read), the upstream list as before.
  const fxSettings = useQuery(fxQ.settings());
  const fxOn = Boolean(fxSettings.data?.enabled);
  // The home path waits only for the first answer: a failed settings call (even one still being retried) means
  // "off", so the upstream list loads at once; a later success with multi-currency on switches to the FX list.
  const fxSettled = fxSettings.isFetched || fxSettings.isError || fxSettings.failureCount > 0;
  const customerCurrency = (customer?.currency || fxSettings.data?.baseCurrency || '').toUpperCase();
  const fxOpen = useQuery({
    ...fxQ.openDocuments('receive', { contactId: customerId, currency: customerCurrency }),
    // Wait for the customer list: its currency picks the list (never the home one by default for a foreign customer).
    enabled: fxOn && !editing && Boolean(customerId && customers.data && customerCurrency),
  });
  const upstreamOpen = useQuery({
    ...q.openInvoices(customerId),
    enabled: !editing && Boolean(customerId) && fxSettled && !fxOn,
  });
  const fxRows = useMemo(
    () => (fxOpen.data ? fxOpen.data.filter((d) => d.due > 0).map(openInvoiceFromFx) : undefined),
    [fxOpen.data],
  );
  const open = fxOn
    ? {
        data: fxRows,
        isError: fxOpen.isError,
        error: fxOpen.error,
        isPending: fxOpen.isPending,
        refetch: fxOpen.refetch,
      }
    : upstreamOpen;
  // A saved payment brings its own grid (applied invoices with this payment's part, then the other open ones).
  const invoices = useMemo(() => editing?.invoices ?? open.data ?? [], [editing, open.data]);
  // A saved payment can't take credits here (they are applied from the credit memo instead).
  const creditsQuery = useQuery({
    ...sfq.customerCredits(customerId),
    enabled: !editing && Boolean(customerId),
  });
  const credits = useMemo(() => (editing ? [] : (creditsQuery.data ?? [])), [editing, creditsQuery.data]);
  const gridState: GridState = !customerId
    ? { kind: 'no-customer' }
    : editing
      ? { kind: 'ready' }
      : open.isError
        ? { kind: 'error', error: open.error, onRetry: () => void open.refetch() }
        : open.isPending
          ? { kind: 'loading' }
          : { kind: 'ready' };

  // Deposit to: the one last used here, else Undeposited Funds (listed first, the QBO default).
  useEffect(() => {
    if (!depositAccountId && accounts.data?.length)
      setDepositAccountId(defaultMoneyAccount(accounts.data, 'receive-payment'));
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
  const usedOf = (t: Record<string, string>) =>
    Object.fromEntries(
      credits.map((c) => [creditKey(c), t[creditKey(c)]?.trim() ? (parseMoney(t[creditKey(c)]!) ?? NaN) : 0]),
    );
  const used = usedOf(creditTexts);
  const sumUsed = (u: Record<string, number>) =>
    Object.values(u).reduce((s, v) => s + (Number.isNaN(v) || v < 0 ? 0 : v), 0);
  const creditsUsed = sumUsed(used);
  const totals = paymentTotals(amountReceived, alloc, creditsUsed);
  // M8-FX slice 3: a payment is in its customer's currency (so are the invoices listed); a foreign one sends a rate.
  const fx = useDocumentFx({
    currency: editing?.currency || customer?.currency,
    date: paymentDate,
    savedRate: editing?.exchangeRate,
  });
  const [fxShown, setFxShown] = useState(false);
  // fx-3b: the engine's gain/loss preview for what is on the form (payment_id on edit). Payments that use credits
  // save through another call, so they get no preview.
  const previewEntries = invoices
    .map((i) => ({ invoiceId: i.id, amount: alloc[i.id] ?? 0 }))
    .filter((e) => e.amount > 0);
  const previewReq: FxPaymentPreviewRequest | null =
    fx.foreign &&
    fx.input.exchangeRate &&
    !readOnly &&
    creditsUsed === 0 &&
    customerId &&
    depositAccountId &&
    paymentDate &&
    (previewEntries.length || amountReceived > 0)
      ? {
          kind: 'receive',
          input: {
            customerId,
            paymentDate,
            amount: amountReceived,
            referenceNo: '',
            depositAccountId,
            memo: '',
            entries: previewEntries,
            exchangeRate: fx.input.exchangeRate,
          },
          ...(editing ? { paymentId: editing.id } : {}),
        }
      : null;
  const preview = usePaymentFxPreview(previewReq);
  // Amounts show in the payment's currency: a foreign customer's own, else the default (home) formatting.
  const shown = (c: number) => moneyIn(c, fx.foreign ? fx.currency : '');

  const setAlloc = (a: Allocation) =>
    setTexts(Object.fromEntries(Object.entries(a).map(([id, v]) => [id, v ? money(v) : ''])));

  const pickCustomer = (id: string) => {
    setCustomerId(id);
    setTexts({});
    setCreditTexts({});
    setAmountText('');
    setErrors({});
  };

  // Entering Amount received applies it to the oldest invoices first, only when the value changed: tabbing through
  // an unchanged amount keeps a split made by hand (or a saved payment's split). Locked rows keep their part.
  const amountAtFocus = useRef<number | null>(null);
  const onAmountFocus = () => {
    amountAtFocus.current = parseMoney(amountText);
  };
  const onAmountBlur = () => {
    if (readOnly) return;
    const c = parseMoney(amountText);
    if (c === null) return;
    setAmountText(money(c));
    if (c === amountAtFocus.current) return;
    const locked = Object.fromEntries(invoices.filter((i) => i.locked).map((i) => [i.id, alloc[i.id] ?? 0]));
    const lockedSum = Object.values(locked).reduce((s, v) => s + v, 0);
    setAlloc({
      ...autoApply(
        c + creditsUsed - lockedSum,
        invoices.filter((i) => !i.locked),
      ),
      ...locked,
    });
  };

  // Ticking a row fills its open balance; Amount received grows to cover what is applied.
  const onToggle = (inv: OpenInvoice, checked: boolean) => {
    const next = toggleRow(alloc, inv, checked);
    setAlloc(next);
    const needed = Math.max(paymentTotals(0, next).amountToApply - creditsUsed, 0);
    if (amountReceived < needed || !amountText.trim()) setAmountText(money(needed));
  };

  // Credits change → the invoices take them first (oldest first), and Amount received is what is left to pay.
  const rebalance = (nextCreditTexts: Record<string, string>) => {
    setCreditTexts(nextCreditTexts);
    const c = sumUsed(usedOf(nextCreditTexts));
    let next = alloc;
    if (paymentTotals(0, alloc).amountToApply < c) {
      next = autoApply(c, invoices);
      setAlloc(next);
    }
    setAmountText(money(Math.max(paymentTotals(0, next).amountToApply - c, 0)));
  };

  const onCreditToggle = (credit: OpenCredit, checked: boolean) => {
    const key = creditKey(credit);
    const others = sumUsed({ ...used, [key]: 0 });
    const amount = checked ? creditToUse(credit, others, invoices) : 0;
    rebalance({ ...creditTexts, [key]: amount ? money(amount) : '' });
  };

  const clear = () => {
    // Locked rows (a saved payment's invoice the engine didn't return) can't be changed, so Clear keeps them.
    setTexts(Object.fromEntries(invoices.filter((i) => i.locked).map((i) => [i.id, texts[i.id] ?? ''])));
    setCreditTexts({});
    setAmountText('');
    setReferenceNo('');
    setMemo('');
    setErrors({});
    setServerError(null);
    // Like Save and new: forget a typed rate and follow the stored rates again (the saved rate when editing).
    fx.reset();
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
    for (const p of customerId ? paymentProblems(amountReceived, alloc, invoices, creditsUsed) : [])
      errs[p.field] = errs[p.field] ? `${errs[p.field]} ${p.message}` : p.message;
    const cp = creditProblems(used, credits);
    if (cp.length) errs.credits = cp.join(' ');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    try {
      if (!editing && creditsUsed > 0) {
        await saveWithCredits(action);
        rememberAccount('receive-payment', depositAccountId);
        return;
      }
      const input = {
        customerId,
        paymentDate,
        amount: amountReceived,
        referenceNo: referenceNo.trim(),
        depositAccountId,
        memo: memo.trim(),
        entries: invoices.map((i) => ({ invoiceId: i.id, amount: alloc[i.id] ?? 0 })),
        ...fx.input,
      };
      const r = editing ? await ds().updatePayment(editing.id, input) : await ds().savePayment(input);
      if (!editing) rememberAccount('receive-payment', depositAccountId);
      await Promise.all(SALES_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      const credit = totals.amountToCredit > 0 ? ` ${shown(totals.amountToCredit)} kept as credit.` : '';
      // M8-FX slice 3: only when the engine reports it (never computed here).
      const gl = (r as { gainLoss?: RealizedGainLoss }).gainLoss;
      const fxNote = gl?.amount
        ? ` Exchange ${gl.amount > 0 ? 'gain' : 'loss'}: ${formatMoney(Math.abs(gl.amount), { symbol: true, currency: gl.currency })}.`
        : '';
      toast(
        `Payment ${r.paymentNo || editing?.paymentNo || ''} of ${shown(amountReceived)} saved.${credit}${fxNote}${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'close') close();
      else {
        pickCustomer('');
        clear();
        fx.reset();
      }
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  /** Credits and the payment in one engine transaction; one Idempotency-Key per Save click (D5). */
  const saveWithCredits = async (action: 'new' | 'close') => {
    const { uses, cash } = allocateCredits(
      credits.map((credit) => ({ credit, amount: used[creditKey(credit)] ?? 0 })).filter((x) => x.amount > 0),
      alloc,
      invoices,
    );
    const cashApplied = Object.values(cash).reduce((s, v) => s + v, 0);
    const payment =
      amountReceived > 0 || cashApplied > 0
        ? {
            customerId,
            paymentDate,
            amount: amountReceived,
            referenceNo: referenceNo.trim(),
            depositAccountId,
            memo: memo.trim(),
            entries: invoices.map((i) => ({ invoiceId: i.id, amount: cash[i.id] ?? 0 })),
            ...fx.input,
          }
        : null;
    await sfs().receivePaymentWithCredits({ customerId, payment, credits: uses }, newIdempotencyKey());
    await Promise.all(
      [...SALES_KEYS, ...SALES_FORM_KEYS].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
    const extra = totals.amountToCredit > 0 ? ` ${shown(totals.amountToCredit)} kept as credit.` : '';
    toast(
      payment
        ? `Payment of ${shown(amountReceived)} saved with ${shown(creditsUsed)} of credits applied.${extra}`
        : `${shown(creditsUsed)} of credits applied.`,
    );
    if (action === 'close') close();
    else {
      pickCustomer('');
      clear();
      fx.reset();
    }
  };

  // A saved payment has no Save and new (like the other edit forms).
  useShortcutHandler('save-and-new', () => void (!readOnly && !editing && save('new')), 1);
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
        if (!readOnly) void save('close');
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
          {voidUnknown ? (
            <div className="mb-4">
              <FormAlert>
                We couldn’t check whether this payment was voided, so it opens read-only. Reload to try again.
              </FormAlert>
            </div>
          ) : null}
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
                {shown(amountReceived)}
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
                readOnly={readOnly}
                aria-invalid={Boolean(errors.paymentDate)}
                onChange={(e) => setPaymentDate(e.target.value)}
                onKeyDown={(e) => {
                  if (readOnly || e.ctrlKey || e.altKey || e.metaKey) return;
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
              <Input
                id="pay-ref"
                value={referenceNo}
                readOnly={readOnly}
                onChange={(e) => setReferenceNo(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="pay-deposit">Deposit to</Label>
              <Select
                id="pay-deposit"
                value={depositAccountId}
                disabled={readOnly}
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
                readOnly={readOnly}
                aria-invalid={Boolean(errors.amount)}
                onChange={(e) => setAmountText(e.target.value)}
                onFocus={onAmountFocus}
                onBlur={onAmountBlur}
              />
              {errors.amount ? <p className="mt-1 text-xs text-danger">{errors.amount}</p> : null}
            </div>
          </div>

          <ForeignCurrencyFields
            fx={fx}
            total={amountReceived}
            showError={fxShown}
            readOnly={readOnly}
            className="mb-4"
          >
            {editing && editing.gainLoss !== undefined ? (
              <GainLossHint saved gainLoss={editing.gainLoss} />
            ) : null}
            {previewReq && preview.preview ? <GainLossHint gainLoss={preview.preview.gainLoss} /> : null}
            {previewReq && !preview.preview && preview.pending ? (
              <p className="text-sm text-muted">Checking the exchange gain or loss…</p>
            ) : null}
          </ForeignCurrencyFields>
          <OutstandingInvoicesGrid
            state={gridState}
            invoices={invoices}
            alloc={alloc}
            texts={texts}
            onTextsChange={setTexts}
            onToggle={onToggle}
            readOnly={readOnly}
            homeCurrency={
              fx.foreign && invoices.some((i) => i.balanceHome !== undefined) ? fx.home : undefined
            }
          />
          {errors.entries ? <p className="mt-1 text-xs text-danger">{errors.entries}</p> : null}

          {editing || !customerId ? null : (
            <CreditsGrid
              credits={credits}
              texts={creditTexts}
              onTextsChange={setCreditTexts}
              onToggle={onCreditToggle}
              onAmountCommit={rebalance}
              error={creditsQuery.isError ? creditsQuery.error : undefined}
              onRetry={() => void creditsQuery.refetch()}
            />
          )}
          {errors.credits ? <p className="mt-1 text-xs text-danger">{errors.credits}</p> : null}

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="pay-memo">Memo</Label>
              <Textarea
                id="pay-memo"
                rows={3}
                value={memo}
                readOnly={readOnly}
                onChange={(e) => setMemo(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <PaymentTotalsPanel totals={totals} />
            </div>
          </div>
        </div>
      </div>

      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        {readOnly ? null : (
          <Button variant="footer" onClick={clear}>
            Clear payment
          </Button>
        )}
        {editing && !voided && !voidUnknown && can('PaymentReceive', 'Delete') ? (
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
            {editing ? null : (
              <Button variant="footer" onClick={() => void save('new')} disabled={saving}>
                Save and new
              </Button>
            )}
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
              description={`${shown(editing.amount)} from ${editing.customerName}`}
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
