import { GainLossHint, PaymentRatesFields, usePaymentFxPreview } from '@/components/ForeignCurrencyFields';
import { billPayableFrom, foreignCurrencies, linesWithRates } from '@/features/currencies/doc-fx';
import { parseRate } from '@/features/currencies/fx-model';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { fxQ } from '@/data/fx-queries';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { newIdempotencyKey } from '@/data/sales-forms';
import { ds } from '@/data/source';
import { vcq } from '@/data/vendor-credits';
import { useIsSampleData } from '@/data/use-sample-data';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { accountTree, CHECK_PAYMENT_TYPES, isUndepositedFunds } from '@/lib/accounts';
import { formatDate, todayIso } from '@/lib/dates';
import { formatTotals, moneyIn, totalsByCurrency } from '@/lib/fx';
import { formatMoney, parseMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { DateField, FieldError, FormTitleBar } from '@/features/expenses/purchase-form';
import {
  creditUses,
  openBillsOrder,
  payBillsProblems,
  paymentLines,
  tickAll,
  tickBill,
  totalPayment,
  vendorCreditTotal,
  type BillAllocation,
  type CreditAllocation,
  type OpenVendorCredit,
} from './pay-bills';
import { useInFlight } from '@/lib/use-in-flight';
import type { BillPaymentLine, BillSummary, FxPaymentPreviewRequest } from '@/data/types';

const money = (cents: number) => formatMoney(cents);
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? NaN) : 0);

/**
 * Pay bills (spec 3.12): payment account, payment date, open bills to tick, total payment amount. P4d: a vendor's
 * open vendor credits fill "Credit applied" first; credits and payments save together in one engine call.
 */
export function PayBillsPage() {
  const search = useSearch({ strict: false }) as { billId?: string; vendorId?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const accounts = useQuery(q.accounts());
  const open = useQuery(q.openBills());
  const prefs = useQuery(q.preferences());
  const vendorCredits = useQuery(vcq.list());
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [creditTexts, setCreditTexts] = useState<Record<string, string>>({});
  const [preselect, setPreselect] = useState(search.billId);
  const [preselectVendor, setPreselectVendor] = useState(search.vendorId);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // M8-FX slice 3: foreign bills need a rate; a foreign payment account pays only its own currency.
  const fxSettings = useQuery(fxQ.settings());
  const fx = fxSettings.data;
  const [rateTexts, setRateTexts] = useState<Record<string, string>>({});
  const [rateShown, setRateShown] = useState(false);
  const home = fx?.baseCurrency ?? '';
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const payAccountCurrency = (accounts.data ?? []).find((a) => a.id === paymentAccountId)?.currency || home;
  // fx-3b: the engine's open bills with currency and home due amount (only the account's currency when it is
  // foreign), replacing the vendor-list lookup of slice 3.
  const fxOpen = useQuery({
    ...fxQ.openDocuments('pay', {
      currency:
        fx?.enabled && payAccountCurrency && payAccountCurrency !== home ? payAccountCurrency : undefined,
    }),
    enabled: Boolean(fx?.enabled),
  });
  const fxDocs = useMemo(() => new Map((fxOpen.data ?? []).map((d) => [d.id, d])), [fxOpen.data]);
  /**
   * A bill's currency: the engine's own field on the bill, else the FX open-bills row. null = not known (still
   * loading or not listed): such a bill can't be paid, or it would post at rate 1.
   */
  const billCurrency = (b: BillSummary): string | null => {
    if (b.currency) return b.currency.toUpperCase();
    const doc = fxDocs.get(b.id);
    return doc?.currency ? doc.currency.toUpperCase() : null;
  };
  // The currency an amount of this bill shows in: '' = the default formatting (multi-currency off).
  const shownCurrency = (b: BillSummary | undefined) => (fx?.enabled && b ? (billCurrency(b) ?? '') : '');

  const payable = useMemo(() => [...(open.data ?? [])].sort(openBillsOrder), [open.data]);
  const payAccounts = useMemo(
    () =>
      accountTree(
        (accounts.data ?? []).filter(
          (a) => a.active && CHECK_PAYMENT_TYPES.includes(a.accountType) && !isUndepositedFunds(a),
        ),
        accounts.data ?? [],
      ),
    [accounts.data],
  );
  const payAccount = payAccounts.find((a) => a.id === paymentAccountId);
  const bills = useMemo(
    () =>
      fx?.enabled
        ? payable.filter((b) => billPayableFrom(billCurrency(b) ?? '', payAccount?.currency, home))
        : payable,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- billCurrency reads fxDocs
    [payable, fx?.enabled, fxDocs, payAccount?.currency, home],
  );
  // Open vendor credits; if they can't be read, bills are simply paid without them.
  const credits: OpenVendorCredit[] = useMemo(
    () =>
      (vendorCredits.data ?? [])
        .filter((c) => !c.voided && c.remaining > 0)
        .map((c) => ({ id: c.id, vendorId: c.vendorId, date: c.date, remaining: c.remaining })),
    [vendorCredits.data],
  );
  const creditsSettled = vendorCredits.isFetched || vendorCredits.isError;

  // Default payment account: Settings → Expenses (when still active), else the one last used here (default-account.ts).
  const prefsSettled = prefs.isFetched || prefs.isError;
  useEffect(() => {
    if (!paymentAccountId && payAccounts.length && prefsSettled) {
      setPaymentAccountId(defaultMoneyAccount(payAccounts, 'pay-bills', prefs.data?.billPaymentAccountId));
    }
  }, [payAccounts, paymentAccountId, prefsSettled, prefs.data]);

  // ?vendorId= (Make payment from the Vendors list): tick every open bill of that vendor.
  useEffect(() => {
    if (!preselectVendor || !open.data || !creditsSettled) return;
    const sorted = [...open.data].sort(openBillsOrder);
    let state = { pay: {} as BillAllocation, credit: {} as CreditAllocation };
    for (const b of sorted.filter((x) => x.vendorId === preselectVendor))
      state = tickBill(state, b, true, credits, sorted);
    setBoth(state);
    setPreselectVendor(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the bills and credits are in
  }, [open.data, preselectVendor, creditsSettled]);

  // ?billId= (Make payment from a bill): tick that bill.
  useEffect(() => {
    if (!preselect || !open.data || !creditsSettled) return;
    const b = open.data.find((x) => x.id === preselect);
    if (b) setBoth(tickBill({ pay: {}, credit: {} }, b, true, credits, open.data));
    setPreselect(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the bills and credits are in
  }, [open.data, preselect, creditsSettled]);

  const alloc: BillAllocation = useMemo(
    () => Object.fromEntries(bills.map((b) => [b.id, cents(texts[b.id] ?? '')])),
    [bills, texts],
  );
  const creditAlloc: CreditAllocation = useMemo(
    () => Object.fromEntries(bills.map((b) => [b.id, cents(creditTexts[b.id] ?? '')])),
    [bills, creditTexts],
  );
  const validAlloc = Object.fromEntries(Object.entries(alloc).map(([k, v]) => [k, Number.isNaN(v) ? 0 : v]));
  const validCredit = Object.fromEntries(
    Object.entries(creditAlloc).map(([k, v]) => [k, Number.isNaN(v) ? 0 : v]),
  );
  const totalCredit = totalPayment(validCredit);
  const asTexts = (a: Record<string, number>) =>
    Object.fromEntries(Object.entries(a).map(([id, c]) => [id, c ? money(c) : '']));
  function setBoth(state: { pay: BillAllocation; credit: CreditAllocation }) {
    setTexts(asTexts(state.pay));
    setCreditTexts(asTexts(state.credit));
  }
  const selected = (id: string) => (validAlloc[id] ?? 0) > 0 || (validCredit[id] ?? 0) > 0;
  const allSelected = bills.length > 0 && bills.every((b) => selected(b.id));
  const hasCredit = (vendorId: string) => vendorCreditTotal(vendorId, credits) > 0;
  const pickedLines = paymentLines(validAlloc, bills);
  const billOf = (billId: string) => bills.find((b) => b.id === billId);
  const lineCurrency = (l: { billId: string }) => {
    const b = billOf(l.billId);
    return b ? billCurrency(b) : null;
  };
  // Picked bills whose currency isn't known: Save waits for it (never guess home and post at rate 1).
  // While the multi-currency setting itself is loading, or when it couldn't be loaded, no picked bill's currency
  // is known (a failed read must never look like "multi-currency off").
  const unknownCurrencyBills =
    fx?.enabled || fxSettings.isPending || fxSettings.isError
      ? bills.filter((b) => selected(b.id) && (!fx || !billCurrency(b)))
      : [];
  const fxCodes = foreignCurrencies(pickedLines.map(lineCurrency), fx);
  const fxTotals: Record<string, number> = {};
  for (const l of pickedLines) {
    const code = lineCurrency(l);
    if (code) fxTotals[code] = (fxTotals[code] ?? 0) + l.amount;
  }
  // Totals per currency, each in its own currency: cents of different currencies are never added up.
  const paymentTotals = totalsByCurrency(
    pickedLines
      .filter((l) => !fx?.enabled || lineCurrency(l))
      .map((l) => ({ currency: shownCurrency(billOf(l.billId)), amount: l.amount })),
  );
  const creditTotals = totalsByCurrency(
    bills
      .filter((b) => (validCredit[b.id] ?? 0) > 0 && (!fx?.enabled || billCurrency(b)))
      .map((b) => ({ currency: shownCurrency(b), amount: validCredit[b.id]! })),
  );
  const unknownBillNames = unknownCurrencyBills
    .map((b) => (b.billNo ? `bill ${b.billNo}` : `the bill from ${b.vendorName}`))
    .join(', ');
  const unknownCurrencyMessage = !unknownCurrencyBills.length
    ? null
    : !fx && fxSettings.isError
      ? `The currency settings couldn’t be loaded, so we can’t tell which currency ${unknownBillNames} ${
          unknownCurrencyBills.length === 1 ? 'is' : 'are'
        } in and ${unknownCurrencyBills.length === 1 ? 'it' : 'they'} can’t be paid. Reload the page to try again.`
      : `We can’t tell which currency ${unknownBillNames} ${unknownCurrencyBills.length === 1 ? 'is' : 'are'} in yet, so ${
          unknownCurrencyBills.length === 1 ? 'it' : 'they'
        } can’t be paid. ${fxOpen.isError ? 'The open bills’ currencies couldn’t be loaded: reload the page to try again.' : 'Wait a moment, or reload the page.'}`;
  // fx-3b: each currency's default rate from the engine (GET /api/ob/fx/rates/resolve); none stored: empty.
  const resolved = useQueries({ queries: fxCodes.map((code) => fxQ.resolve(code, paymentDate)) });
  const rateText = (code: string) => rateTexts[code] ?? resolved[fxCodes.indexOf(code)]?.data ?? '';
  const rateProblems: Record<string, string> = {};
  const checkedRates: Record<string, string> = {};
  for (const code of fxCodes) {
    const parsed = rateText(code).trim()
      ? parseRate(rateText(code))
      : { error: `Enter the exchange rate for ${code}.` };
    if ('rate' in parsed) checkedRates[code] = parsed.rate;
    else rateProblems[code] = parsed.error;
  }

  // fx-3b: a foreign bill is shown with its home due amount; home-only lists keep their columns.
  const showHome = Boolean(fx?.enabled) && bills.some((b) => (billCurrency(b) ?? home) !== home);
  // fx-3b: one gain/loss preview per foreign vendor payment (vendors using a credit save through another call).
  const previewGroups = previewRequests(
    linesWithRates(pickedLines, lineCurrency, checkedRates, fx),
    { paymentAccountId, paymentDate },
    (vendorId) =>
      bills.some((b) => b.vendorId === vendorId && (validCredit[b.id] ?? 0) > 0) ||
      Boolean(unknownCurrencyBills.length),
  ).map((g) => ({ ...g, name: bills.find((b) => b.vendorId === g.vendorId)?.vendorName ?? '' }));

  const close = () => {
    // Back to where the form was opened from; straight to the list when it was opened directly.
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/bills' });
  };

  const inFlight = useInFlight();
  const save = inFlight(async () => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!paymentAccountId) errs.paymentAccountId = 'Choose a payment account';
    if (!paymentDate) errs.paymentDate = 'Enter the payment date';
    const bad = bills.filter((b) => Number.isNaN(alloc[b.id]) || Number.isNaN(creditAlloc[b.id]));
    const problems = bad.length
      ? bad.map((b) => `Enter a valid amount for bill ${b.billNo || b.vendorName}.`)
      : payBillsProblems(validAlloc, bills, validCredit, credits);
    if (problems.length) errs.bills = problems.join(' ');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (unknownCurrencyMessage) {
      setServerError(unknownCurrencyMessage);
      return;
    }
    if (Object.keys(rateProblems).length) {
      setRateShown(true);
      setServerError(Object.values(rateProblems).join(' '));
      return;
    }
    setSaving(true);
    try {
      const r = await ds().payBills({
        paymentAccountId,
        paymentDate,
        payments: linesWithRates(pickedLines, lineCurrency, checkedRates, fx),
        vendorCredits: creditUses(validCredit, bills, credits),
        // One key per Save click: a double click or a retry of this click can't pay or apply twice.
        idempotencyKey: newIdempotencyKey(),
      });
      if (r.paid.length) rememberAccount('pay-bills', paymentAccountId);
      await Promise.all(
        [...PURCHASE_KEYS, ['vendor-credits']].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      // One vendor's bills share its currency; the paid totals stay per currency.
      const vendorCode = (vendorId: string) => shownCurrency(bills.find((b) => b.vendorId === vendorId));
      const paid = formatTotals(
        totalsByCurrency(r.paid.map((p) => ({ currency: vendorCode(p.vendorId), amount: p.amount }))),
      );
      const vendorName = (id: string) => bills.find((b) => b.vendorId === id)?.vendorName ?? 'a vendor';
      if (r.failed) {
        // Keep only the failed and unpaid rows selected; the paid ones are gone from the open list.
        const paidVendors = new Set(r.paid.map((p) => p.vendorId));
        setTexts((t) =>
          Object.fromEntries(
            Object.entries(t).filter(
              ([id]) => !paidVendors.has(bills.find((b) => b.id === id)?.vendorId ?? ''),
            ),
          ),
        );
        setServerError(
          `${r.paid.length ? `Paid ${r.paid.map((p) => vendorName(p.vendorId)).join(', ')} (${paid}). ` : ''}Couldn’t pay ${vendorName(r.failed.vendorId)}: ${r.failed.message}`,
        );
        return;
      }
      const creditText = totalCredit ? ` ${formatTotals(creditTotals)} of vendor credit applied.` : '';
      toast(
        `${r.paid.length} ${r.paid.length === 1 ? 'bill payment' : 'bill payments'} of ${paid} saved.${creditText}${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      close();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-close', () => void save(), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  if (accounts.isError || open.isError)
    return (
      <LoadError
        className="mt-10"
        error={accounts.error ?? open.error}
        onRetry={() => {
          void accounts.refetch();
          void open.refetch();
        }}
      />
    );
  if (!accounts.data || !open.data) return <Loading label="Loading…" />;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Pay bills"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <FormTitleBar icon={Banknote} title="Pay bills" sample={sample} onClose={close} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="pb-account">Payment account</Label>
                <Select
                  id="pb-account"
                  value={paymentAccountId}
                  aria-invalid={Boolean(errors.paymentAccountId)}
                  onChange={(e) => setPaymentAccountId(e.target.value)}
                >
                  {payAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fullName}
                    </option>
                  ))}
                </Select>
                <FieldError>{errors.paymentAccountId}</FieldError>
                {payAccount && payAccount.balance !== null ? (
                  <p className="mt-1 text-xs text-muted">
                    Balance{' '}
                    <span className="num">
                      {moneyIn(payAccount.balance, fx?.enabled ? payAccount.currency || home : '')}
                    </span>
                  </p>
                ) : null}
              </div>
              <div className="w-44">
                <Label htmlFor="pb-date">Payment date</Label>
                <DateField
                  id="pb-date"
                  value={paymentDate}
                  invalid={Boolean(errors.paymentDate)}
                  onChange={setPaymentDate}
                />
                <FieldError>{errors.paymentDate}</FieldError>
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total payment amount</p>
              <div aria-live="polite" data-testid="pay-bills-total">
                {paymentTotals.length > 1 ? (
                  // Several currencies: one total each, in its own currency (never added together).
                  paymentTotals.map((t) => (
                    <p
                      key={t.currency}
                      className="num text-[24px] font-semibold leading-tight tracking-tight"
                    >
                      {moneyIn(t.amount, t.currency)}
                    </p>
                  ))
                ) : (
                  <p className="num text-[34px] font-semibold leading-tight tracking-tight">
                    {formatTotals(paymentTotals, fx?.enabled ? home : '')}
                  </p>
                )}
              </div>
            </div>
          </div>

          <PaymentRatesFields
            codes={fxCodes}
            home={home}
            rateText={rateText}
            onChange={(code, text) => setRateTexts((t) => ({ ...t, [code]: text }))}
            totals={fxTotals}
            feed={Boolean(fx?.feedConfigured)}
            problems={rateShown ? rateProblems : {}}
          />
          {previewGroups.length ? (
            <div className="mt-2 space-y-1" data-testid="pay-bills-gain-loss">
              {previewGroups.map((g) => (
                <VendorGainLoss key={g.vendorId} name={g.name} req={g.req} />
              ))}
            </div>
          ) : null}
          <div className="mt-6 flex items-center gap-2 text-sm md:hidden">
            <Checkbox
              id="pb-select-all-phone"
              aria-label="Pay all open bills"
              checked={allSelected}
              onCheckedChange={(c) => setBoth(tickAll(bills, c === true, credits))}
            />
            <label htmlFor="pb-select-all-phone">Select all bills</label>
          </div>
          <div className="mt-2 relative rounded-md border border-border bg-surface md:mt-6 md:overflow-x-auto">
            <table
              role="table"
              className="w-full border-collapse text-sm md:min-w-[820px] max-md:block"
              aria-label="Open bills"
            >
              <thead role="rowgroup" className="max-md:hidden">
                <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="h-9 w-10 pl-3">
                    <Checkbox
                      aria-label="Select all bills"
                      checked={allSelected}
                      onCheckedChange={(c) => setBoth(tickAll(bills, c === true, credits))}
                    />
                  </th>
                  <th className="px-2">Payee</th>
                  <th className="px-2">Ref no.</th>
                  <th className="px-2">Due date</th>
                  <th className="px-2 text-right">Open balance</th>
                  {showHome ? (
                    <th scope="col" className="px-2 text-right">
                      Open balance ({home})
                    </th>
                  ) : null}
                  <th className="w-40 px-2 text-right">Credit applied</th>
                  <th className="w-40 px-2 text-right">Payment</th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="max-md:block">
                {bills.length === 0 ? (
                  <tr>
                    <td role="cell" colSpan={showHome ? 8 : 7} className="px-3 py-6 text-center text-muted">
                      No open bills. Bills you enter show here until they are paid.
                    </td>
                  </tr>
                ) : (
                  bills.map((b) => {
                    const label = b.billNo || `from ${b.vendorName}`;
                    return (
                      <tr
                        key={b.id}
                        role="row"
                        className={`border-b border-border last:border-b-0 ${PHONE_ROW}`}
                      >
                        <td role="cell" className="pl-3 max-md:row-span-4 max-md:p-0 max-md:pt-1">
                          <Checkbox
                            aria-label={`Pay bill ${label}`}
                            checked={selected(b.id)}
                            onCheckedChange={(c) =>
                              setBoth(
                                tickBill(
                                  { pay: validAlloc, credit: validCredit },
                                  b,
                                  c === true,
                                  credits,
                                  bills,
                                ),
                              )
                            }
                          />
                        </td>
                        <td
                          role="cell"
                          className="px-2 py-1.5 max-md:col-span-2 max-md:p-0 max-md:font-medium"
                        >
                          {b.vendorName}
                        </td>
                        <td role="cell" data-label="Ref no." className={`px-2 ${PHONE_CELL}`}>
                          {b.billNo}
                        </td>
                        <td
                          role="cell"
                          data-label="Due date"
                          className={`num px-2 ${PHONE_CELL} ${b.dueDate < todayIso() ? 'text-danger' : ''}`}
                        >
                          {formatDate(b.dueDate)}
                        </td>
                        <td
                          role="cell"
                          data-label="Open balance"
                          className={`num px-2 text-right ${PHONE_CELL} max-md:text-left`}
                        >
                          {money(b.balance)}
                        </td>
                        {showHome ? (
                          <td
                            role="cell"
                            className={`num px-2 text-right ${PHONE_CELL} max-md:col-span-2 max-md:text-left`}
                            data-label={`Open balance (${home})`}
                            data-testid="balance-home"
                          >
                            {fxDocs.get(b.id) ? moneyIn(fxDocs.get(b.id)!.dueHome, home) : '—'}
                          </td>
                        ) : null}
                        <td
                          role="cell"
                          data-label="Credit applied"
                          className={`px-2 py-1 ${PHONE_CELL} max-md:p-0 max-md:empty:hidden`}
                        >
                          {hasCredit(b.vendorId) || creditTexts[b.id] ? (
                            <Input
                              aria-label={`Credit applied to bill ${label}`}
                              inputMode="decimal"
                              className="num h-8 text-right"
                              value={creditTexts[b.id] ?? ''}
                              onChange={(e) => setCreditTexts({ ...creditTexts, [b.id]: e.target.value })}
                              onBlur={() => {
                                const c = parseMoney(creditTexts[b.id] ?? '');
                                if (c !== null) setCreditTexts({ ...creditTexts, [b.id]: money(c) });
                              }}
                            />
                          ) : null}
                        </td>
                        <td
                          role="cell"
                          data-label="Payment"
                          className={`px-2 py-1 ${PHONE_CELL} max-md:col-span-2 max-md:p-0`}
                        >
                          <Input
                            aria-label={`Payment for bill ${label}`}
                            inputMode="decimal"
                            className="num h-8 text-right"
                            value={texts[b.id] ?? ''}
                            onChange={(e) => setTexts({ ...texts, [b.id]: e.target.value })}
                            onBlur={() => {
                              const c = parseMoney(texts[b.id] ?? '');
                              if (c !== null) setTexts({ ...texts, [b.id]: money(c) });
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {totalCredit > 0 ? (
            <p className="mt-2 text-sm text-muted">
              Vendor credit applied: <span className="num">{formatTotals(creditTotals)}</span>
            </p>
          ) : null}
          {vendorCredits.isError ? (
            <LoadError
              className="mx-0 mt-2"
              title="Vendor credits couldn’t be loaded, so bills are paid in full."
              error={vendorCredits.error}
              onRetry={() => void vendorCredits.refetch()}
            />
          ) : null}
          <FieldError>{errors.bills}</FieldError>
          {unknownCurrencyMessage && unknownCurrencyMessage !== serverError ? (
            <p className="mt-2 text-sm text-danger" role="status">
              {unknownCurrencyMessage}
            </p>
          ) : null}
          <div className="mt-4 max-w-xl">
            <FormAlert>{serverError}</FormAlert>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button variant="footer" onClick={() => setBoth({ pay: {}, credit: {} })}>
          Clear payment
        </Button>
        <div className="ml-auto">
          <Button variant="footer-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save and close'}
          </Button>
        </div>
      </div>
    </form>
  );
}

// Phone (under md): each bill is a small card instead of a wide table row, so the open balance, credit applied and
// the payment box sit next to the checkbox with no sideways scrolling. Desktop keeps the table unchanged.
const PHONE_ROW =
  'max-md:grid max-md:grid-cols-[2rem_1fr_1fr] max-md:items-start max-md:gap-x-3 max-md:gap-y-2 max-md:px-3 max-md:py-3';
const PHONE_CELL =
  'max-md:block max-md:p-0 max-md:before:block max-md:before:text-xs max-md:before:text-muted max-md:before:content-[attr(data-label)]';

/**
 * fx-3b: the preview request of each foreign vendor's payment on Pay bills: the lines that carry a rate, grouped by
 * vendor, as the bill-payment body the save sends. `skip(vendorId)` leaves a vendor out.
 */
export function previewRequests(
  lines: readonly BillPaymentLine[],
  head: { paymentAccountId: string; paymentDate: string },
  skip: (vendorId: string) => boolean = () => false,
): { vendorId: string; req: FxPaymentPreviewRequest }[] {
  if (!head.paymentAccountId || !head.paymentDate) return [];
  const groups = new Map<string, BillPaymentLine[]>();
  for (const l of lines) {
    if (!l.exchangeRate || l.amount <= 0) continue;
    groups.set(l.vendorId, [...(groups.get(l.vendorId) ?? []), l]);
  }
  return [...groups]
    .filter(([vendorId]) => !skip(vendorId))
    .map(([vendorId, ls]) => ({
      vendorId,
      req: {
        kind: 'pay',
        input: {
          vendorId,
          paymentAccountId: head.paymentAccountId,
          paymentDate: head.paymentDate,
          paymentNo: '',
          memo: '',
          entries: ls.map((l) => ({ billId: l.billId, amount: l.amount })),
          exchangeRate: ls[0]!.exchangeRate,
        },
      },
    }));
}

function VendorGainLoss({ name, req }: { name: string; req: FxPaymentPreviewRequest }) {
  const { preview, pending } = usePaymentFxPreview(req);
  if (!preview)
    return pending ? <p className="text-sm text-muted">Checking the exchange gain or loss…</p> : null;
  return (
    <div className="flex gap-2 text-sm">
      {name ? <span className="font-medium">{name}:</span> : null}
      <GainLossHint gainLoss={preview.gainLoss} />
    </div>
  );
}
