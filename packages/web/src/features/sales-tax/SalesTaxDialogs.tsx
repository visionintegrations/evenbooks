/** Sales tax dialogs: agency, tax payment, adjustment, file/unfile, void and combined rate. */
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q, SALES_TAX_KEYS } from '@/data/queries';
import { ds } from '@/data/source';
import type {
  AdjustmentReason,
  FilingFrequency,
  ReportingMethod,
  SalesTaxRate,
  TaxAgency,
  TaxPaymentDoc,
  TaxPeriod,
} from '@/data/types';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useInFlight } from '@/lib/use-in-flight';
import {
  adjustmentAccounts,
  adjustmentPeriods,
  adjustmentProblems,
  agencyProblems,
  combinedRateProblems,
  FREQUENCY_LABEL,
  METHOD_LABEL,
  parseTaxAmount,
  payFromAccounts,
  paymentPeriods,
  paymentProblems,
  periodLabel,
  REASON_LABEL,
  salesTaxErrorMessage,
  signedAdjustment,
  toggleComponent,
  type Problems,
} from './sales-tax-logic';
import { useSalesTaxAbilities } from './use-sales-tax-abilities';
import { AppName } from '@/components/brand/AppName';

const money = (c: number) => formatMoney(c, { symbol: true });

export function useInvalidateSalesTax() {
  const queryClient = useQueryClient();
  return () => Promise.all(SALES_TAX_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

function Field({
  id,
  label,
  error,
  children,
  hint,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !error ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Footer({ onCancel, saving, label }: { onCancel: () => void; saving: boolean; label: string }) {
  return (
    <div className="mt-5 flex justify-end gap-2">
      <Button type="button" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" disabled={saving}>
        {saving ? 'Saving…' : label}
      </Button>
    </div>
  );
}

/**
 * Period choices, newest first, only where the engine accepts them: a payment may go to any started period,
 * filed or not; an adjustment only to an unfiled one.
 */
function PeriodSelect({
  id,
  kind,
  periods,
  value,
  onChange,
}: {
  id: string;
  kind: 'payment' | 'adjustment';
  periods: TaxPeriod[];
  value: string;
  onChange: (v: string) => void;
}) {
  const today = todayIso();
  const choices = kind === 'payment' ? paymentPeriods(periods, today) : adjustmentPeriods(periods, today);
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose a period</option>
      {choices.map((p) => (
        <option key={p.periodStart} value={p.periodStart}>
          {periodLabel(p)} · {p.filed ? 'filed · ' : ''}owed {money(p.owed)}
        </option>
      ))}
    </Select>
  );
}

// ------------------------------------------------------------------ agency

export function AgencyDialog({ agency, onDone }: { agency: TaxAgency | null; onDone: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [name, setName] = useState(agency?.name ?? '');
  const [filingFrequency, setFrequency] = useState<FilingFrequency>(agency?.filingFrequency ?? 'quarterly');
  const [startDate, setStartDate] = useState(agency?.startDate ?? `${todayIso().slice(0, 7)}-01`);
  const [reportingMethod, setMethod] = useState<ReportingMethod>(agency?.reportingMethod ?? 'accrual');
  const [registrationNumber, setReg] = useState(agency?.registrationNumber ?? '');
  const [active, setActive] = useState(agency?.active ?? true);
  const [problems, setProblems] = useState<Problems>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();

  const submit = inFlight(async () => {
    setServerError(null);
    const p = agencyProblems({ name, startDate });
    setProblems(p);
    if (Object.keys(p).length) return;
    setSaving(true);
    try {
      await ds().saveTaxAgency(agency?.id ?? null, {
        name,
        filingFrequency,
        startDate,
        reportingMethod,
        registrationNumber,
        ...(agency ? { active } : {}),
      });
      await invalidate();
      toast(agency ? 'Agency saved.' : `${name.trim()} added.`);
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title={agency ? 'Edit agency' : 'Add a tax agency'}
      description="Who you pay sales tax to, and how often you file with them."
    >
      <form
        className="grid grid-cols-1 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        <Field id="agency-name" label="Agency name" error={problems.name}>
          <Input id="agency-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="agency-frequency" label="Filing frequency">
            <Select
              id="agency-frequency"
              value={filingFrequency}
              onChange={(e) => setFrequency(e.target.value as FilingFrequency)}
            >
              {(Object.keys(FREQUENCY_LABEL) as FilingFrequency[]).map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABEL[f]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            id="agency-start"
            label="Start of first period"
            error={problems.startDate}
            hint="The 1st of a month."
          >
            <Input
              id="agency-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field id="agency-method" label="Reporting method">
            <Select
              id="agency-method"
              value={reportingMethod}
              onChange={(e) => setMethod(e.target.value as ReportingMethod)}
            >
              {(Object.keys(METHOD_LABEL) as ReportingMethod[]).map((m) => (
                <option key={m} value={m}>
                  {METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="agency-reg" label="Registration no. (optional)">
            <Input
              id="agency-reg"
              value={registrationNumber}
              onChange={(e) => setReg(e.target.value)}
              maxLength={50}
            />
          </Field>
        </div>
        {agency ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active
          </label>
        ) : null}
        <FormAlert>{serverError}</FormAlert>
        <Footer onCancel={onDone} saving={saving} label="Save" />
      </form>
    </DialogContent>
  );
}

// ------------------------------------------------------------------ tax payment

export function TaxPaymentDialog({
  agency,
  periods,
  periodStart: initialPeriod,
  onDone,
}: {
  agency: TaxAgency;
  periods: TaxPeriod[];
  periodStart?: string;
  onDone: () => void;
}) {
  const accounts = useQuery(q.accounts());
  const can = useSalesTaxAbilities();
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const owedFor = (start: string) => periods.find((p) => p.periodStart === start)?.owed ?? 0;
  const [periodStart, setPeriod] = useState(initialPeriod ?? '');
  const [paymentDate, setDate] = useState(todayIso());
  const [amount, setAmount] = useState(() => {
    const owed = owedFor(initialPeriod ?? '');
    return owed > 0 ? formatMoney(owed) : '';
  });
  const [bankAccountId, setBank] = useState('');
  const [referenceNo, setRef] = useState('');
  const [memo, setMemo] = useState('');
  const [fileReturn, setFileReturn] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();
  const banks = payFromAccounts(accounts.data ?? []);
  const alreadyFiled = periods.find((p) => p.periodStart === periodStart)?.filed ?? false;
  // Filing needs TaxRate Edit; the engine refuses the whole payment without it, so only offer it to who can.
  const filing = fileReturn && can.file && !alreadyFiled;

  const submit = inFlight(async () => {
    setServerError(null);
    const p = paymentProblems({ periodStart, paymentDate, amount, bankAccountId });
    setProblems(p);
    if (Object.keys(p).length) return;
    setSaving(true);
    try {
      const cents = parseTaxAmount(amount)!;
      await ds().recordTaxPayment({
        agencyId: agency.id,
        periodStart,
        paymentDate,
        amount: cents,
        bankAccountId,
        referenceNo,
        memo,
        fileReturn: filing,
      });
      await invalidate();
      toast(`Tax payment of ${money(cents)} recorded${filing ? ' and the return filed' : ''}.`);
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent title="Record tax payment" description={agency.name}>
      <form
        className="grid grid-cols-1 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        <Field id="pay-period" label="Period" error={problems.periodStart}>
          <PeriodSelect
            id="pay-period"
            kind="payment"
            periods={periods}
            value={periodStart}
            onChange={(v) => {
              setPeriod(v);
              const owed = owedFor(v);
              if (owed > 0) setAmount(formatMoney(owed));
            }}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="pay-date" label="Payment date" error={problems.paymentDate}>
            <Input id="pay-date" type="date" value={paymentDate} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field id="pay-amount" label="Amount" error={problems.amount}>
            <Input
              id="pay-amount"
              inputMode="decimal"
              className="num text-right"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => {
                const c = parseTaxAmount(amount);
                if (c !== null) setAmount(formatMoney(c));
              }}
            />
          </Field>
        </div>
        <Field id="pay-bank" label="Pay from" error={problems.bankAccountId}>
          {accounts.isPending ? (
            <Loading label="Loading accounts…" />
          ) : (
            <Select id="pay-bank" value={bankAccountId} onChange={(e) => setBank(e.target.value)}>
              <option value="">Choose a bank or cash account</option>
              {banks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="pay-ref" label="Ref no. (optional)">
            <Input
              id="pay-ref"
              value={referenceNo}
              onChange={(e) => setRef(e.target.value)}
              maxLength={100}
            />
          </Field>
          <Field id="pay-memo" label="Memo (optional)">
            <Input id="pay-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </Field>
        </div>
        {can.file && !alreadyFiled ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={fileReturn} onChange={(e) => setFileReturn(e.target.checked)} />
            Also mark this period’s return as filed
          </label>
        ) : null}
        <FormAlert>{serverError}</FormAlert>
        <Footer onCancel={onDone} saving={saving} label="Record payment" />
      </form>
    </DialogContent>
  );
}

// ------------------------------------------------------------------ adjustment

export function TaxAdjustmentDialog({
  agency,
  periods,
  periodStart: initialPeriod,
  onDone,
}: {
  agency: TaxAgency;
  periods: TaxPeriod[];
  periodStart?: string;
  onDone: () => void;
}) {
  const accounts = useQuery(q.accounts());
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [periodStart, setPeriod] = useState(initialPeriod ?? '');
  const [adjustmentDate, setDate] = useState(todayIso());
  const [direction, setDirection] = useState<'increase' | 'decrease'>('decrease');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<AdjustmentReason | ''>('');
  const [accountId, setAccount] = useState('');
  const [memo, setMemo] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();
  const choices = adjustmentAccounts(accounts.data ?? []);

  const submit = inFlight(async () => {
    setServerError(null);
    const p = adjustmentProblems({ periodStart, adjustmentDate, amount, accountId, reason });
    setProblems(p);
    if (Object.keys(p).length || !reason) return;
    setSaving(true);
    try {
      const cents = signedAdjustment(direction, parseTaxAmount(amount)!);
      await ds().recordTaxAdjustment({
        agencyId: agency.id,
        periodStart,
        adjustmentDate,
        amount: cents,
        accountId,
        reason,
        memo,
      });
      await invalidate();
      toast(`Adjustment of ${money(cents)} recorded.`);
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title="Record tax adjustment"
      description={`${agency.name} · changes what you owe without a payment`}
    >
      <form
        className="grid grid-cols-1 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        <Field id="adj-period" label="Period" error={problems.periodStart}>
          <PeriodSelect
            id="adj-period"
            kind="adjustment"
            periods={periods}
            value={periodStart}
            onChange={setPeriod}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="adj-date" label="Adjustment date" error={problems.adjustmentDate}>
            <Input
              id="adj-date"
              type="date"
              value={adjustmentDate}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field id="adj-reason" label="Reason" error={problems.reason}>
            <Select
              id="adj-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as AdjustmentReason)}
            >
              <option value="">Choose a reason</option>
              {(Object.keys(REASON_LABEL) as AdjustmentReason[]).map((r) => (
                <option key={r} value={r}>
                  {REASON_LABEL[r]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <fieldset className="flex gap-4 text-sm">
          <legend className="sr-only">Direction</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="adj-direction"
              checked={direction === 'decrease'}
              onChange={() => setDirection('decrease')}
            />
            Decrease what I owe
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="adj-direction"
              checked={direction === 'increase'}
              onChange={() => setDirection('increase')}
            />
            Increase what I owe
          </label>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <Field id="adj-amount" label="Amount" error={problems.amount}>
            <Input
              id="adj-amount"
              inputMode="decimal"
              className="num text-right"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field id="adj-account" label="Account" error={problems.accountId}>
            <Select id="adj-account" value={accountId} onChange={(e) => setAccount(e.target.value)}>
              <option value="">Choose an account</option>
              {choices.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field id="adj-memo" label="Memo (optional)">
          <Textarea id="adj-memo" rows={2} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </Field>
        <FormAlert>{serverError}</FormAlert>
        <Footer onCancel={onDone} saving={saving} label="Record adjustment" />
      </form>
    </DialogContent>
  );
}

// ------------------------------------------------------------------ file / unfile

export function FileReturnDialog({
  agency,
  period,
  unfile,
  onDone,
}: {
  agency: TaxAgency;
  period: TaxPeriod;
  unfile?: boolean;
  onDone: () => void;
}) {
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();

  const submit = inFlight(async () => {
    setServerError(null);
    setSaving(true);
    try {
      if (unfile) await ds().unfileTaxReturn(agency.id, period.periodStart);
      else await ds().fileTaxReturn(agency.id, period.periodStart);
      await invalidate();
      toast(unfile ? 'Return reopened.' : 'Return marked as filed.');
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title={unfile ? 'Reopen this return?' : 'File return'}
      description={`${agency.name} · ${periodLabel(period)}`}
    >
      {unfile ? (
        <p className="text-sm">
          Reopening lets you change transactions in this period again. File it again once you’ve sent the
          agency a corrected return.
        </p>
      ) : (
        <>
          <p className="text-sm">
            Send the return to the agency yourself, then mark it filed here. <AppName /> saves these amounts
            and stops changes to transactions in the period.
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-y-1 text-sm">
            <dt>Tax collected</dt>
            <dd className="num text-right">{money(period.collected)}</dd>
            <dt>Adjustments</dt>
            <dd className="num text-right">{money(period.adjusted)}</dd>
            <dt>Payments</dt>
            <dd className="num text-right">{money(-period.paid)}</dd>
            <dt className="font-semibold">Net owed</dt>
            <dd className="num text-right font-semibold">{money(period.owed)}</dd>
          </dl>
        </>
      )}
      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" disabled={saving} onClick={() => void submit()}>
          {unfile ? 'Reopen return' : 'Mark as filed'}
        </Button>
      </div>
    </DialogContent>
  );
}

// ------------------------------------------------------------------ void

export function VoidTaxDocDialog({ doc, onDone }: { doc: TaxPaymentDoc; onDone: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [reason, setReason] = useState('');
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();
  const what = doc.type === 'payment' ? 'payment' : 'adjustment';

  const submit = inFlight(async () => {
    setServerError(null);
    setSaving(true);
    try {
      await ds().voidTaxPayment(doc.id, reason);
      await invalidate();
      toast(`Tax ${what} voided.`);
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title={`Void this tax ${what}?`}
      description={`${money(doc.amount)} · ${periodLabel(doc)}`}
    >
      <p className="text-sm">
        Voiding reverses its journal entry and keeps the record, marked as voided.
        {doc.type === 'adjustment'
          ? ' An adjustment can only be voided while its period isn’t filed.'
          : ' A payment can be voided even if its period is filed.'}
      </p>
      <div className="mt-3">
        <Label htmlFor="void-reason">Reason (optional)</Label>
        <Input id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} />
      </div>
      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="danger" disabled={saving} onClick={() => void submit()}>
          Void {what}
        </Button>
      </div>
    </DialogContent>
  );
}

// ------------------------------------------------------------------ combined rate

export function CombinedRateDialog({
  rate,
  rates,
  onDone,
}: {
  rate: SalesTaxRate | null;
  rates: SalesTaxRate[];
  onDone: () => void;
}) {
  const toast = useToast();
  const invalidate = useInvalidateSalesTax();
  const [name, setName] = useState(rate?.name ?? '');
  const [code, setCode] = useState(rate?.code ?? '');
  // null: the saved description couldn't be read; leave it alone unless the user types one.
  const [description, setDescription] = useState(rate?.description ?? '');
  const original = rate?.components.map((c) => c.id) ?? [];
  const [componentIds, setComponents] = useState<string[]>(original);
  const [problems, setProblems] = useState<Problems>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useInFlight();
  const singles = rates.filter((r) => !r.isCombined && r.active);
  const total = singles.filter((r) => componentIds.includes(r.id)).reduce((s, r) => s + r.rate, 0);

  const submit = inFlight(async () => {
    setServerError(null);
    const p = combinedRateProblems({ name, code, componentIds });
    setProblems(p);
    if (Object.keys(p).length) return;
    setSaving(true);
    try {
      const unknown = rate !== null && rate.description === null && description === '';
      await ds().saveCombinedRate(rate?.id ?? null, {
        name,
        code,
        description: unknown ? undefined : description,
        componentIds,
      });
      await invalidate();
      toast(rate ? 'Combined rate saved.' : 'Combined rate added.');
      onDone();
    } catch (err) {
      setServerError(salesTaxErrorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  return (
    <DialogContent
      title={rate ? 'Edit combined rate' : 'New combined rate'}
      description="One rate on the invoice, split between the agencies of its parts."
    >
      <form
        className="grid grid-cols-1 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        <div className="grid grid-cols-2 gap-3">
          <Field id="cr-name" label="Name" error={problems.name}>
            <Input id="cr-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} />
          </Field>
          <Field id="cr-code" label="Code" error={problems.code}>
            <Input id="cr-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={255} />
          </Field>
        </div>
        <Field id="cr-description" label="Description (optional)">
          <Input id="cr-description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <fieldset>
          <legend className="text-sm font-medium">Rates included</legend>
          <ul className="mt-1 max-h-48 overflow-auto rounded-md border border-border">
            {singles.map((r) => (
              <li key={r.id} className="border-b border-border px-3 py-1.5 last:border-b-0">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={componentIds.includes(r.id)}
                    onChange={(e) =>
                      setComponents(toggleComponent(componentIds, r.id, e.target.checked, original))
                    }
                  />
                  <span className="flex-1">{r.name}</span>
                  <span className="text-muted">{r.agencyName ?? 'No agency'}</span>
                  <span className="num w-16 text-right">{r.rate}%</span>
                </label>
              </li>
            ))}
          </ul>
          {problems.componentIds ? <p className="mt-1 text-xs text-danger">{problems.componentIds}</p> : null}
        </fieldset>
        <p className="text-sm">
          Combined rate: <span className="num font-semibold">{Number(total.toFixed(4))}%</span>
        </p>
        <FormAlert>{serverError}</FormAlert>
        <Footer onCancel={onDone} saving={saving} label="Save" />
      </form>
    </DialogContent>
  );
}
