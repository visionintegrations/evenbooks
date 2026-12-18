/**
 * P4c paid-at-sale forms (design/p4-credits-paid-at-sale.md, "Web"): Sales receipt and Refund receipt, one page
 * driven by `SalesFormKind`. New documents use the invoice's line grid and post at once (D8, never a draft). A
 * saved one opens with its amounts read-only and Void under More; a refund receipt can still change its text
 * (message, memo, payment method, check no.), like the engine allows (D3). P4d adds the Credit memo: it posts
 * against the customer's balance, and once saved More offers Apply to invoices, Give a refund and Void, with the
 * "Applied to" history (Remove, void a refund) under the lines.
 */
import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { useMemo, useRef, useState } from 'react';
import { useParams, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronDown, FileMinus, ReceiptText, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { VoidTxnDialog } from '@/components/VoidTxnDialog';
import { fxQ } from '@/data/fx-queries';
import { q } from '@/data/queries';
import {
  newIdempotencyKey,
  PAYMENT_METHODS,
  sfs,
  type CreditMemo,
  type RefundReceipt,
  type SalesReceipt,
} from '@/data/sales-forms';
import { SALES_FORM_KEYS, sfq } from '@/data/sales-forms-queries';
import type { Account, DepositAccount, Dimensions, Preferences, Product, TaxRate } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { DateField, LineGrid } from '@/features/invoices/InvoiceFormPage';
import type { InvoiceValues } from '@/features/invoices/invoice-schema';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  NewFooter,
  ReadField,
  useClose,
} from '@/features/money/MoneyFormShell';
import { DimensionSelect } from '@/features/expenses/purchase-form';
import { isForeign } from '@/features/currencies/doc-fx';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useInFlight } from '@/lib/use-in-flight';
import { useFreshPreferences } from '@/features/settings/use-fresh-preferences';
import {
  checkNumberAllowed,
  CREDIT_MEMO_LOCKED_HINT,
  defaultSalesForm,
  depositChoices,
  fromSalesDoc,
  salesFormSettingsDefaults,
  usesSalesSettings,
  withoutAutoNumber,
  RECEIPT_LOCKED_HINT,
  REFUND_LOCKED_HINT,
  refundChoices,
  SALES_FORM_CONFIG,
  salesFormAbilities,
  salesFormTotals,
  schemaFor,
  toCreditMemoInput,
  toRefundReceiptEdit,
  toRefundReceiptInput,
  toSalesReceiptInput,
  type SalesFormKind,
  type SalesFormValues,
} from './sales-form-logic';
import { ApplyCreditDialog, CreditActivity, CreditRefundDialog } from './CreditMemoActions';

/** M8-FX slice 3: refund receipts stay in the home currency until the engine converts them. */
const REFUND_HOME_ONLY =
  'Refund receipts are home-currency only for now. This customer uses another currency, so this refund receipt can’t be saved.';
const REFUND_FX_LOADING =
  'Checking the currency settings. This refund receipt can be saved once they have loaded.';
const REFUND_FX_FAILED =
  'The currency settings couldn’t be loaded, so we can’t tell whether this customer uses the home currency. This refund receipt can’t be saved yet: reload the page to try again.';

const ICONS: Record<SalesFormKind, React.ReactNode> = {
  'sales-receipt': <ReceiptText className="size-5 text-primary" />,
  'refund-receipt': <Undo2 className="size-5 text-primary" />,
  'credit-memo': <FileMinus className="size-5 text-primary" />,
};

const VOID_EFFECT: Record<SalesFormKind, string> = {
  'sales-receipt':
    'Its sale, tax and the money it put in the deposit account are reversed on the receipt date.',
  'refund-receipt':
    'Both its credit and the refund are reversed on the refund date, so the money goes back into the account.',
  'credit-memo': 'The credit it gave the customer, and its tax, are reversed on the credit memo date.',
};

export function SalesReceiptNewPage() {
  return <SalesFormLoader kind="sales-receipt" />;
}
export function RefundReceiptNewPage() {
  return <SalesFormLoader kind="refund-receipt" />;
}
export function CreditMemoNewPage() {
  return <SalesFormLoader kind="credit-memo" />;
}
export function CreditMemoViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <SalesFormLoader kind="credit-memo" id={id} />;
}
export function SalesReceiptViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <SalesFormLoader kind="sales-receipt" id={id} />;
}
export function RefundReceiptViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <SalesFormLoader kind="refund-receipt" id={id} />;
}

interface Refs {
  customers: { id: string; displayName: string; email?: string; billingAddress: string; currency?: string }[];
  products: Product[];
  taxRates: TaxRate[];
  deposit: DepositAccount[];
  accounts: Account[];
  dims: Dimensions;
}

/** Loads what both forms need (and the saved document when `id` is given), then renders the form. */
function SalesFormLoader({ kind, id }: { kind: SalesFormKind; id?: string }) {
  const customers = useQuery(q.customers());
  const products = useQuery(q.products());
  const taxRates = useQuery(q.taxRates());
  const deposit = useQuery(q.depositAccounts());
  const accounts = useQuery(q.accounts());
  const dims = useQuery(q.dimensions());
  const doc = useQuery({
    ...(kind === 'sales-receipt'
      ? sfq.salesReceipt(id ?? '')
      : kind === 'credit-memo'
        ? sfq.creditMemo(id ?? '')
        : sfq.refundReceipt(id ?? '')),
    enabled: Boolean(id),
  } as ReturnType<typeof sfq.salesReceipt>);
  // G39: a new sales receipt or credit memo takes its number and message from Settings → Sales.
  const fresh = useFreshPreferences(!id && usesSalesSettings(kind));
  const all = [customers, products, taxRates, deposit, accounts, dims, ...(id ? [doc] : [])];
  const failed = all.find((x) => x.isError);
  if (failed) return <LoadError error={failed.error} onRetry={() => all.forEach((x) => void x.refetch())} />;
  if (all.some((x) => !x.data) || !fresh.ready) return <Loading label="Loading…" />;
  const refs: Refs = {
    customers: customers.data!,
    products: products.data!,
    taxRates: taxRates.data!,
    deposit: deposit.data!,
    accounts: accounts.data!,
    dims: dims.data!,
  };
  return (
    <SalesForm
      key={id ?? 'new'}
      kind={kind}
      refs={refs}
      doc={id ? (doc.data as SalesReceipt | RefundReceipt | CreditMemo) : undefined}
      prefs={fresh.prefs}
    />
  );
}

function SalesForm({
  kind,
  refs,
  doc,
  prefs,
}: {
  kind: SalesFormKind;
  refs: Refs;
  doc?: SalesReceipt | RefundReceipt | CreditMemo;
  /** Settings → Sales, for a new form's number and message (G39). */
  prefs?: Preferences;
}) {
  const cfg = SALES_FORM_CONFIG[kind];
  const sample = useIsSampleData();
  const toast = useToast();
  const queryClient = useQueryClient();
  const close = useClose(cfg.listPath);
  const can = useCan();
  const abilities = salesFormAbilities(can, kind);
  const search = useSearch({ strict: false }) as { customerId?: string };
  const saved = Boolean(doc);
  const voided = Boolean(doc?.voided);

  const undepositedIds = useMemo(
    () => new Set(refs.deposit.filter((a) => a.isUndepositedFunds).map((a) => a.id)),
    [refs.deposit],
  );
  const depositOpts = useMemo(() => depositChoices(refs.deposit), [refs.deposit]);
  const refundOpts = useMemo(
    () => refundChoices(refs.accounts, undepositedIds),
    [refs.accounts, undepositedIds],
  );
  const defaultAccount = kind === 'sales-receipt' ? depositOpts.defaultId : '';
  // The newest settings seen (save and new reads them again), so Clear also starts from the next number.
  const latestPrefs = useRef(prefs);
  const blank = (p: Preferences | undefined = latestPrefs.current) => ({
    ...defaultSalesForm(defaultAccount),
    ...salesFormSettingsDefaults(kind, p),
    customerId: search.customerId ?? '',
  });

  const form = useForm<SalesFormValues>({
    resolver: zodResolver(schemaFor(kind)),
    defaultValues: doc ? fromSalesDoc(doc) : blank(),
  });
  const { control, register, setValue, handleSubmit, reset, formState } = form;
  const lines = useFieldArray({ control, name: 'lines', keyName: 'fieldKey' });
  const v = useWatch({ control }) as SalesFormValues;
  const taxRate = refs.taxRates.find((t) => t.id === v.taxRateId)?.rate ?? 0;
  const totals = salesFormTotals(v, taxRate);
  const customer = refs.customers.find((c) => c.id === v.customerId);
  // M8-FX slice 3: sales receipts and credit memos for a foreign customer show and send the rate. Refund
  // receipts stay home-only until the engine converts them.
  const fx = useDocumentFx({
    currency: kind === 'refund-receipt' ? null : customer?.currency,
    date: v.date,
    savedRate: doc && 'exchangeRate' in doc ? doc.exchangeRate : undefined,
  });
  const [fxShown, setFxShown] = useState(false);
  // The engine doesn't convert refund receipts yet: one for a foreign customer would post at rate 1, so it can't
  // be saved.
  const fxSettings = useQuery({ ...fxQ.settings(), enabled: kind === 'refund-receipt' });
  const refundForeign = kind === 'refund-receipt' && isForeign(fxSettings.data, customer?.currency);
  // While the setting loads, or when it failed, "not foreign" is unknown: a customer whose currency isn't the
  // company's home currency (or with home unknown too) can't get a refund receipt until it's known.
  const fxUnknown =
    kind === 'refund-receipt' && !fxSettings.data && (fxSettings.isPending || fxSettings.isError);
  const homeCurrency = useQuery({ ...q.baseCurrency(), enabled: fxUnknown });
  const customerCurrency = (customer?.currency ?? '').toUpperCase();
  const refundCurrencyUnknown =
    fxUnknown && customerCurrency !== '' && customerCurrency !== (homeCurrency.data ?? '').toUpperCase();
  const refundBlocked = refundForeign
    ? REFUND_HOME_ONLY
    : refundCurrencyUnknown
      ? fxSettings.isError
        ? REFUND_FX_FAILED
        : REFUND_FX_LOADING
      : null;
  const refundAccount = refs.accounts.find((a) => a.id === v.accountId);
  const checkAllowed = kind === 'refund-receipt' && checkNumberAllowed(refundAccount);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const activityRef = useRef<HTMLElement>(null);
  const memo = kind === 'credit-memo' && doc ? (doc as CreditMemo) : null;
  const canApply = Boolean(memo && !voided && memo.remaining > 0 && can('CreditNote', 'Edit'));
  const canRefund = Boolean(memo && !voided && memo.remaining > 0 && can('CreditNote', 'Refund'));
  const afterSave = useRef<'new' | 'close'>('close');
  const inFlight = useInFlight();

  const invalidate = () =>
    Promise.all(SALES_FORM_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const create = inFlight(async (values: SalesFormValues) => {
    setServerError(null);
    if (refundBlocked) {
      setServerError(refundBlocked);
      return;
    }
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    // One key per Save click: a retry of this click cannot post twice.
    const key = newIdempotencyKey();
    try {
      let number = '';
      if (kind === 'sales-receipt') {
        const res = await sfs().createSalesReceipt({ ...toSalesReceiptInput(values), ...fx.input }, key);
        number = res.receipt.number;
        if (!res.paymentDetailsSaved)
          toast(`Sales receipt ${number} saved, but its payment method wasn’t stored. Try again later.`);
      } else if (kind === 'credit-memo') {
        number = (await sfs().createCreditMemo({ ...toCreditMemoInput(values), ...fx.input }, key)).number;
      } else {
        const res = await sfs().createRefundReceipt(toRefundReceiptInput(values, checkAllowed), key);
        number = res.number;
      }
      await invalidate();
      toast(`${cfg.title} ${number} saved.`);
      if (afterSave.current === 'new') {
        // The engine moved the next number on; read it again for the blank form.
        // If that read fails, keep the last settings (default message) but leave the number for the engine.
        const next = usesSalesSettings(kind)
          ? await queryClient
              .fetchQuery({ ...q.preferences(), staleTime: 0 })
              .catch(() => (latestPrefs.current ? withoutAutoNumber(latestPrefs.current, kind) : undefined))
          : undefined;
        latestPrefs.current = next;
        reset(blank(next));
        fx.reset();
      } else close();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  const saveText = inFlight(async (values: SalesFormValues) => {
    if (!doc) return;
    setServerError(null);
    setSaving(true);
    try {
      const updated = await sfs().editRefundReceipt(doc.id, toRefundReceiptEdit(values, checkAllowed));
      await invalidate();
      reset(fromSalesDoc(updated));
      toast('Refund receipt updated.');
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  const submitNew = (mode: 'new' | 'close') => {
    afterSave.current = mode;
    void handleSubmit((values) => void create(values))();
  };

  const readOnly = saved; // amounts, lines, date, customer and account
  const textLocked = voided || (saved && (kind !== 'refund-receipt' || !abilities.edit));
  const err = formState.errors;
  const accountOptions =
    kind === 'sales-receipt'
      ? depositOpts.options.map((a) => ({ id: a.id, label: a.name }))
      : refundOpts.map((a) => ({
          id: a.id,
          label:
            a.balance === null ? a.name : `${a.name} (balance ${formatMoney(a.balance, { symbol: true })})`,
        }));
  const accountName = (id: string) =>
    refs.deposit.find((a) => a.id === id)?.name ?? refs.accounts.find((a) => a.id === id)?.name ?? '';
  const dimName = (opts: { id: string; name: string }[], id: string) =>
    opts.find((o) => o.id === id)?.name ?? '';
  const methodLabel = PAYMENT_METHODS.find(([m]) => m === v.paymentMethod)?.[1] ?? '';
  const total = doc ? doc.total : totals.total;

  const footer = saved ? (
    <>
      <Button variant="footer" onClick={close}>
        Close
      </Button>
      <div className="ml-auto flex gap-2">
        {!voided && (abilities.void || canApply || canRefund) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="footer">
                More <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canApply ? (
                <DropdownMenuItem onSelect={() => setApplyOpen(true)}>Apply to invoices</DropdownMenuItem>
              ) : null}
              {canRefund ? (
                <DropdownMenuItem onSelect={() => setRefundOpen(true)}>Give a refund</DropdownMenuItem>
              ) : null}
              {abilities.void ? (
                <DropdownMenuItem onSelect={() => setVoidOpen(true)}>Void</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {!textLocked ? (
          <Button
            variant="footer-primary"
            disabled={saving || !formState.isDirty}
            onClick={() => void handleSubmit((values) => void saveText(values))()}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        ) : null}
      </div>
    </>
  ) : (
    <NewFooter
      onCancel={close}
      onClear={() => {
        reset(blank());
        fx.reset();
      }}
      onSaveNew={() => submitNew('new')}
      saving={saving || !abilities.create}
    />
  );

  return (
    <MoneyFormShell
      title={doc ? `${cfg.title} ${doc.number}` : cfg.title}
      icon={ICONS[kind]}
      sample={sample}
      voided={voided}
      onClose={close}
      onSubmit={saved ? undefined : () => submitNew('close')}
      footer={footer}
    >
      <div className="flex items-start justify-between gap-6">
        <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-3">
          {readOnly ? (
            <ReadField label="Customer">{doc?.customerName || customer?.displayName}</ReadField>
          ) : (
            <div>
              <Label htmlFor="sf-customer">Customer</Label>
              <Combobox
                id="sf-customer"
                ariaLabel="Customer"
                options={refs.customers.map((c) => ({ value: c.id, label: c.displayName }))}
                value={v.customerId}
                invalid={Boolean(err.customerId)}
                onChange={(id) => setValue('customerId', id, { shouldDirty: true, shouldValidate: true })}
                placeholder="Choose a customer"
              />
              {err.customerId ? <p className="mt-1 text-xs text-danger">{err.customerId.message}</p> : null}
            </div>
          )}
          <ReadField label="Email">{customer?.email}</ReadField>
          <ReadField label="Billing address">
            <span className="whitespace-pre-line">{customer?.billingAddress}</span>
          </ReadField>
          {readOnly ? (
            <ReadField label={cfg.dateLabel}>{formatDate(v.date)}</ReadField>
          ) : (
            <div>
              <Label htmlFor="sf-date">{cfg.dateLabel}</Label>
              <DateField
                id="sf-date"
                value={v.date}
                invalid={Boolean(err.date)}
                onChange={(d) => setValue('date', d, { shouldDirty: true })}
              />
            </div>
          )}
          {kind === 'credit-memo' ? null : textLocked ? (
            <ReadField label="Payment method">{methodLabel}</ReadField>
          ) : (
            <div>
              <Label htmlFor="sf-method">Payment method</Label>
              <Select id="sf-method" {...register('paymentMethod')}>
                <option value="">—</option>
                {PAYMENT_METHODS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {kind === 'sales-receipt' ? (
            readOnly ? (
              <ReadField label="Reference no.">{v.referenceNo}</ReadField>
            ) : (
              <div>
                <Label htmlFor="sf-ref">Reference no.</Label>
                <Input id="sf-ref" {...register('referenceNo')} />
              </div>
            )
          ) : null}
          {kind === 'credit-memo' ? null : readOnly ? (
            <ReadField label={cfg.accountLabel}>{accountName(v.accountId)}</ReadField>
          ) : (
            <div>
              <Label htmlFor="sf-account">{cfg.accountLabel}</Label>
              <Select
                id="sf-account"
                aria-invalid={Boolean(err.accountId) || undefined}
                {...register('accountId')}
              >
                <option value="">Choose an account</option>
                {accountOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </Select>
              {err.accountId ? <p className="mt-1 text-xs text-danger">{err.accountId.message}</p> : null}
            </div>
          )}
          {checkAllowed ? (
            textLocked ? (
              <ReadField label="Check no.">{v.checkNumber}</ReadField>
            ) : (
              <div>
                <Label htmlFor="sf-check">Check no.</Label>
                <Input id="sf-check" maxLength={20} {...register('checkNumber')} />
              </div>
            )
          ) : null}
          {refs.dims.locations.enabled ? (
            readOnly ? (
              <ReadField label={refs.dims.locations.label}>
                {dimName(refs.dims.locations.options, v.locationId)}
              </ReadField>
            ) : (
              <DimensionSelect
                id="sf-location"
                label={refs.dims.locations.label}
                options={refs.dims.locations.options}
                value={v.locationId}
                onChange={(id) => setValue('locationId', id, { shouldDirty: true })}
              />
            )
          ) : null}
          {refs.dims.classes.enabled ? (
            readOnly ? (
              <ReadField label="Class">{dimName(refs.dims.classes.options, v.classId)}</ReadField>
            ) : (
              <DimensionSelect
                id="sf-class"
                label="Class"
                options={refs.dims.classes.options}
                value={v.classId}
                onChange={(id) => setValue('classId', id, { shouldDirty: true })}
              />
            )
          ) : null}
          {readOnly ? (
            <ReadField label={`${cfg.title} no.`}>{v.number}</ReadField>
          ) : (
            <div>
              <Label htmlFor="sf-number">{cfg.title} no.</Label>
              <Input id="sf-number" placeholder="Next number" {...register('number')} />
            </div>
          )}
        </div>
        <BigAmount label={cfg.totalLabel}>{formatMoney(total, { symbol: true })}</BigAmount>
      </div>

      {saved ? (
        <p className="mt-4 rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">
          {voided
            ? `This ${cfg.noun} is voided.`
            : kind === 'refund-receipt'
              ? REFUND_LOCKED_HINT
              : kind === 'credit-memo'
                ? CREDIT_MEMO_LOCKED_HINT
                : RECEIPT_LOCKED_HINT}
        </p>
      ) : null}

      {refundBlocked && !saved ? (
        <p
          className="mt-4 rounded-md border border-border bg-surface px-3 py-2 text-sm text-danger"
          role="status"
        >
          {refundBlocked}
        </p>
      ) : null}
      <ForeignCurrencyFields
        fx={fx}
        total={totals.total}
        showError={fxShown}
        readOnly={readOnly}
        className="mt-4"
      />
      <div className="mt-5">
        {readOnly ? (
          <ReadOnlyLines values={v} products={refs.products} />
        ) : (
          <>
            <LineGrid
              form={form as unknown as UseFormReturn<InvoiceValues>}
              lines={lines as unknown as Parameters<typeof LineGrid>[0]['lines']}
              products={refs.products}
              cols={{ serviceDate: false, sku: false }}
            />
            {err.lines ? (
              <p className="mt-1 text-xs text-danger">{err.lines.message ?? err.lines.root?.message}</p>
            ) : null}
          </>
        )}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-6 md:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          <div>
            <Label htmlFor="sf-message">{cfg.messageLabel}</Label>
            <Textarea id="sf-message" rows={3} readOnly={textLocked} {...register('message')} />
          </div>
          <div>
            <Label htmlFor="sf-memo">Note for statements</Label>
            <Textarea id="sf-memo" rows={2} readOnly={textLocked} {...register('memo')} />
          </div>
          <FormAlert>{serverError}</FormAlert>
        </div>
        <ReceiptTotals
          kind={kind}
          form={form}
          totals={totals}
          total={total}
          taxRates={refs.taxRates}
          editable={!readOnly}
          remaining={memo && !voided ? memo.remaining : null}
        />
      </div>

      {memo ? (
        <>
          <CreditActivity
            ref={activityRef}
            memo={memo}
            canEdit={!voided && can('CreditNote', 'Edit')}
            canVoidRefund={!voided && can('CreditNote', 'Delete') && can('CreditNote', 'Refund')}
          />
          <ApplyCreditDialog open={applyOpen} memo={memo} onClose={() => setApplyOpen(false)} />
          <CreditRefundDialog
            open={refundOpen}
            memo={memo}
            accounts={refundOpts}
            onClose={() => setRefundOpen(false)}
          />
        </>
      ) : null}

      {doc ? (
        <VoidTxnDialog
          open={voidOpen}
          what={cfg.noun}
          effect={VOID_EFFECT[kind]}
          onClose={() => setVoidOpen(false)}
          onVoid={(reason) =>
            kind === 'sales-receipt'
              ? sfs().voidSalesReceipt(doc.id, reason)
              : kind === 'credit-memo'
                ? sfs().voidCreditMemo(doc.id, reason)
                : sfs().voidRefundReceipt(doc.id, reason)
          }
          unapply={
            memo
              ? {
                  label: 'Show where it’s applied',
                  onClick: () => {
                    setVoidOpen(false);
                    activityRef.current?.scrollIntoView?.({ block: 'start' });
                    activityRef.current?.focus();
                  },
                }
              : undefined
          }
          onVoided={() => {
            setVoidOpen(false);
            toast(`The ${cfg.noun} is voided.`);
            void invalidate();
          }}
        />
      ) : null}
    </MoneyFormShell>
  );
}

function ReadOnlyLines({ values, products }: { values: SalesFormValues; products: Product[] }) {
  const rows = values.lines.filter((l) => l.kind === 'item' && l.productId);
  const name = (id: string) => products.find((p) => p.id === id)?.name ?? '';
  return (
    <table className="w-full text-sm" aria-label="Lines">
      <thead>
        <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
          <th className="py-2">#</th>
          <th className="py-2">Product or service</th>
          <th className="py-2">Description</th>
          <th className="py-2 text-right">Qty</th>
          <th className="py-2 text-right">Rate</th>
          <th className="py-2 text-right">Amount</th>
          <th className="py-2 text-center">Tax</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((l, i) => (
          <tr key={l.key} className="border-b border-border">
            <td className="py-2">{i + 1}</td>
            <td className="py-2">{name(l.productId)}</td>
            <td className="py-2">{l.description}</td>
            <td className="num py-2 text-right">{l.qty}</td>
            <td className="num py-2 text-right">{l.rate}</td>
            <td className="num py-2 text-right">{l.amount}</td>
            <td className="py-2 text-center">{l.taxable ? 'Yes' : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReceiptTotals({
  kind,
  form,
  totals,
  total,
  taxRates,
  editable,
  remaining = null,
}: {
  kind: SalesFormKind;
  form: UseFormReturn<SalesFormValues>;
  totals: ReturnType<typeof salesFormTotals>;
  /** The engine's total for a saved document, the form's otherwise. */
  total: number;
  taxRates: TaxRate[];
  editable: boolean;
  /** A saved credit memo's credit not yet applied or refunded. */
  remaining?: number | null;
}) {
  const { register, control, setValue } = form;
  const taxRateId = useWatch({ control, name: 'taxRateId' });
  const row = 'flex items-center justify-between gap-3 py-1.5';
  const money = (c: number) => formatMoney(c, { symbol: true });
  return (
    <dl
      className="self-start rounded-md border border-border bg-surface px-4 py-3 text-sm"
      aria-label="Totals"
    >
      <div className={row}>
        <dt className="font-medium">Subtotal</dt>
        <dd className="num">{money(totals.subtotal)}</dd>
      </div>
      <div className={row}>
        <dt className="flex items-center gap-2">
          {editable ? (
            <>
              <Select aria-label="Discount type" className="h-7 w-40" {...register('discountKind')}>
                <option value="percent">Discount percent</option>
                <option value="value">Discount value</option>
              </Select>
              <Input
                aria-label="Discount"
                className="num h-7 w-20 text-right"
                inputMode="decimal"
                {...register('discountValue')}
              />
            </>
          ) : (
            'Discount'
          )}
        </dt>
        <dd className="num">{money(-totals.discount)}</dd>
      </div>
      <div className={row}>
        <dt>
          {editable ? (
            <Select
              aria-label="Sales tax rate"
              className="h-7 w-48"
              value={taxRateId}
              onChange={(e) => setValue('taxRateId', e.target.value, { shouldDirty: true })}
            >
              <option value="">No sales tax</option>
              {taxRates
                .filter((t) => t.id)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
            </Select>
          ) : (
            (taxRates.find((t) => t.id === taxRateId)?.label ?? 'Sales tax')
          )}
        </dt>
        <dd className="num">{money(totals.tax)}</dd>
      </div>
      <div className={cn(row, 'mt-1 border-t border-border pt-2.5')}>
        <dt className="font-semibold">Total</dt>
        <dd className="num font-semibold">{money(total)}</dd>
      </div>
      {kind === 'sales-receipt' ? (
        <>
          <div className={row}>
            <dt className="text-muted">Amount paid</dt>
            <dd className="num text-muted">{money(total)}</dd>
          </div>
          <div className={cn(row, 'border-t border-border pt-2.5 text-base')}>
            <dt className="font-semibold">Balance due</dt>
            <dd className="num font-semibold">{money(0)}</dd>
          </div>
        </>
      ) : kind === 'credit-memo' ? (
        <>
          <div className={cn(row, 'border-t border-border pt-2.5 text-base')}>
            <dt className="font-semibold">Total credit</dt>
            <dd className="num font-semibold">{money(total)}</dd>
          </div>
          {remaining !== null ? (
            <div className={row}>
              <dt className="text-muted">Credit remaining</dt>
              <dd className="num text-muted">{money(remaining)}</dd>
            </div>
          ) : null}
        </>
      ) : (
        <div className={cn(row, 'border-t border-border pt-2.5 text-base')}>
          <dt className="font-semibold">Total refunded</dt>
          <dd className="num font-semibold">{money(total)}</dd>
        </div>
      )}
    </dl>
  );
}
