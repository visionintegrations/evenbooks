import { useMemo, useState } from 'react';
import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, ChevronDown } from 'lucide-react';
import {
  ForeignCurrencyFields,
  GainLossHint,
  useDocumentFx,
  usePaymentFxPreview,
} from '@/components/ForeignCurrencyFields';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { BillPaymentDetail, FxPaymentPreviewRequest } from '@/data/types';
import { moneyIn } from '@/lib/fx';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { accountTree, CHECK_PAYMENT_TYPES } from '@/lib/accounts';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import { DateField, FieldError, FormTitleBar } from '@/features/expenses/purchase-form';
import { VoidPaymentDialog } from '@/features/payments/VoidPaymentDialog';
import { billPaymentProblems, billPaymentTotal, type BillAllocation } from './bill-payment-edit';

const money = (cents: number) => formatMoney(cents);
const cents = (text: string) => (text.trim() ? (parseMoney(text) ?? 0) : 0);

export const billPaymentDetailQuery = (id: string) => ({
  queryKey: ['bill-payments', 'detail', id],
  queryFn: () => ds().billPayment(id),
});

/** M8 P6 (G14): a saved bill payment (`/bill-payments/$id`): change the bills paid and amounts, or void it. */
export function BillPaymentFormPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const detail = useQuery(billPaymentDetailQuery(id));
  if (detail.isError)
    return <LoadError className="mt-10" error={detail.error} onRetry={() => void detail.refetch()} />;
  if (!detail.data) return <Loading label="Loading bill payment…" />;
  return <BillPaymentForm key={`${id}:${detail.dataUpdatedAt}`} payment={detail.data} />;
}

function BillPaymentForm({ payment }: { payment: BillPaymentDetail }) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const can = useCan();
  const accounts = useQuery(q.accounts());
  const [paymentAccountId, setPaymentAccountId] = useState(payment.paymentAccountId);
  const [paymentDate, setPaymentDate] = useState(payment.paymentDate);
  const [paymentNo, setPaymentNo] = useState(payment.paymentNo);
  const [memo, setMemo] = useState(payment.memo);
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(payment.entries.filter((e) => e.amount > 0).map((e) => [e.billId, money(e.amount)])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [voiding, setVoiding] = useState(false);
  // Fail closed: when the void status couldn't be read, the payment may be voided, so it opens read-only.
  const readOnly = payment.voided || Boolean(payment.voidUnknown) || !can('PaymentMade', 'Edit');

  const payAccounts = useMemo(
    () =>
      accountTree(
        (accounts.data ?? []).filter(
          (a) =>
            (a.active && CHECK_PAYMENT_TYPES.includes(a.accountType)) || a.id === payment.paymentAccountId,
        ),
        accounts.data ?? [],
      ),
    [accounts.data, payment.paymentAccountId],
  );
  const alloc: BillAllocation = useMemo(
    () => Object.fromEntries(payment.bills.map((b) => [b.id, cents(texts[b.id] ?? '')])),
    [payment.bills, texts],
  );
  const total = billPaymentTotal(alloc);
  // fx-3b: a foreign vendor's payment shows its currency, the stored rate (editable) and the gain/loss.
  const fx = useDocumentFx({
    currency: payment.currency,
    date: paymentDate,
    savedRate: payment.exchangeRate,
  });
  const [fxShown, setFxShown] = useState(false);
  const entries = payment.bills.map((b) => ({ billId: b.id, amount: alloc[b.id] ?? 0 }));
  const previewReq: FxPaymentPreviewRequest | null =
    fx.foreign && fx.input.exchangeRate && !readOnly && paymentAccountId && paymentDate && total > 0
      ? {
          kind: 'pay',
          input: {
            vendorId: payment.vendorId,
            paymentAccountId,
            paymentDate,
            paymentNo: '',
            memo: '',
            entries: entries.filter((e) => e.amount > 0),
            exchangeRate: fx.input.exchangeRate,
          },
          paymentId: payment.id,
        }
      : null;
  const preview = usePaymentFxPreview(previewReq);
  const shown = (c: number) => (fx.foreign ? moneyIn(c, fx.currency) : formatMoney(c, { symbol: true }));

  const close = () => {
    if (window.history.length > 1) router.history.back();
    else void navigate({ to: '/bill-payments' });
  };

  const invalidate = () =>
    Promise.all(
      [...PURCHASE_KEYS, ['bill-payments', 'detail', payment.id]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );

  const inFlight = useInFlight();
  const save = inFlight(async () => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!paymentAccountId) errs.paymentAccountId = 'Choose a payment account';
    if (!paymentDate) errs.paymentDate = 'Enter the payment date';
    const problems = billPaymentProblems(alloc, payment.bills);
    if (problems.length) errs.entries = problems.join(' ');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    try {
      const r = await ds().updateBillPayment(payment.id, {
        vendorId: payment.vendorId,
        paymentAccountId,
        paymentDate,
        paymentNo,
        memo,
        entries,
        ...fx.input,
      });
      await invalidate();
      const gl = r.gainLoss;
      const fxNote = gl?.amount
        ? ` Exchange ${gl.amount > 0 ? 'gain' : 'loss'}: ${moneyIn(Math.abs(gl.amount), gl.currency)}.`
        : '';
      toast(`Bill payment of ${shown(total)} to ${payment.vendorName} saved.${fxNote}`);
      close();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-close', () => void (!readOnly && save()), 1);
  useShortcutHandler('new-expense', close, 1);

  const voidIt = async (reason: string) => {
    await ds().voidBillPayment(payment.id, reason);
    await invalidate();
    toast(`Bill payment to ${payment.vendorName} voided.`);
  };

  if (accounts.isError)
    return <LoadError className="mt-10" error={accounts.error} onRetry={() => void accounts.refetch()} />;
  if (!accounts.data) return <Loading label="Loading…" />;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Bill payment"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <FormTitleBar
        icon={Banknote}
        title={payment.paymentNo ? `Bill payment ${payment.paymentNo}` : 'Bill payment'}
        sample={sample}
        onClose={close}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          {payment.voidUnknown ? (
            <div className="mb-4">
              <FormAlert>
                We couldn’t check whether this bill payment was voided, so it opens read-only. Reload to try
                again.
              </FormAlert>
            </div>
          ) : null}
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-64">
                <Label htmlFor="bp-payee">Payee</Label>
                <Input id="bp-payee" value={payment.vendorName} readOnly />
              </div>
              <div className="w-72">
                <Label htmlFor="bp-account">Payment account</Label>
                <Select
                  id="bp-account"
                  value={paymentAccountId}
                  disabled={readOnly}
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
              </div>
              <div className="w-44">
                <Label htmlFor="bp-date">Payment date</Label>
                <DateField
                  id="bp-date"
                  value={paymentDate}
                  onChange={setPaymentDate}
                  invalid={Boolean(errors.paymentDate)}
                />
                <FieldError>{errors.paymentDate}</FieldError>
              </div>
              <div className="w-40">
                <Label htmlFor="bp-no">Ref no.</Label>
                <Input
                  id="bp-no"
                  value={paymentNo}
                  readOnly={readOnly}
                  onChange={(e) => setPaymentNo(e.target.value)}
                />
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {shown(payment.voided ? 0 : total)}
              </p>
              {payment.voided ? <Badge tone="danger">Voided</Badge> : null}
            </div>
          </div>

          <ForeignCurrencyFields
            fx={fx}
            total={total}
            showError={fxShown}
            readOnly={readOnly}
            className="mt-4"
          >
            {payment.gainLoss !== undefined ? <GainLossHint saved gainLoss={payment.gainLoss} /> : null}
            {previewReq && preview.preview ? <GainLossHint gainLoss={preview.preview.gainLoss} /> : null}
            {previewReq && !preview.preview && preview.pending ? (
              <p className="text-sm text-muted">Checking the exchange gain or loss…</p>
            ) : null}
          </ForeignCurrencyFields>
          <h2 className="mt-6 text-base font-semibold">Bills</h2>
          <div className="mt-2 relative overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full min-w-[760px] border-collapse text-sm" aria-label="Bills">
              <thead>
                <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="h-9 w-10 pl-3">
                    <span className="sr-only">Pay</span>
                  </th>
                  <th className="px-2">Description</th>
                  <th className="px-2">Due date</th>
                  <th className="px-2 text-right">Original amount</th>
                  <th className="px-2 text-right">Open balance</th>
                  <th className="w-40 px-2 text-right">Payment</th>
                </tr>
              </thead>
              <tbody>
                {payment.bills.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-muted">
                      No bills to show.
                    </td>
                  </tr>
                ) : (
                  payment.bills.map((b) => (
                    <tr key={b.id} className="border-b border-border last:border-b-0">
                      <td className="pl-3">
                        <Checkbox
                          aria-label={`Pay bill ${b.billNo || b.id}`}
                          checked={(alloc[b.id] ?? 0) > 0}
                          disabled={readOnly}
                          onCheckedChange={(v) =>
                            setTexts({ ...texts, [b.id]: v === true ? money(b.balance) : '' })
                          }
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        Bill {b.billNo ? `# ${b.billNo}` : ''} ({formatDate(b.billDate)})
                      </td>
                      <td className="num px-2">{formatDate(b.dueDate)}</td>
                      <td className="num px-2 text-right">{money(b.total)}</td>
                      <td className="num px-2 text-right">{money(b.balance)}</td>
                      <td className="px-2 py-1">
                        <Input
                          aria-label={`Payment for bill ${b.billNo || b.id}`}
                          inputMode="decimal"
                          className="num h-8 text-right"
                          value={texts[b.id] ?? ''}
                          readOnly={readOnly}
                          onChange={(e) => setTexts({ ...texts, [b.id]: e.target.value })}
                          onBlur={() => {
                            const c = parseMoney(texts[b.id] ?? '');
                            if (c !== null) setTexts({ ...texts, [b.id]: money(c) });
                          }}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <FieldError>{errors.entries}</FieldError>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="bp-memo">Memo</Label>
              <Textarea
                id="bp-memo"
                rows={3}
                value={memo}
                readOnly={readOnly}
                onChange={(e) => setMemo(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
                <div className="flex justify-between py-1.5">
                  <dt>Total payment</dt>
                  <dd className="num">{formatMoney(payment.voided ? 0 : total, { symbol: true })}</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </div>

      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        {!payment.voided && !payment.voidUnknown && can('PaymentMade', 'Delete') ? (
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
          <div className="ml-auto">
            <Button variant="footer-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save and close'}
            </Button>
          </div>
        )}
      </div>
      <Dialog open={voiding} onOpenChange={setVoiding}>
        {voiding ? (
          <VoidPaymentDialog
            title="Void this bill payment?"
            description={`${formatMoney(payment.amount, { symbol: true })} to ${payment.vendorName}`}
            appliesTo="bills"
            onVoid={voidIt}
            onDone={() => setVoiding(false)}
          />
        ) : null}
      </Dialog>
    </form>
  );
}
