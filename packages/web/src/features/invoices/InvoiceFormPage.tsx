import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronDown, CircleHelp, FileText, GripVertical, History, Settings, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { AttachmentsBox } from '@/features/attachments/AttachmentsBox';
import { useFormAttachments } from '@/features/attachments/use-form-attachments';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useToast } from '@/components/ui/toast';
import { q, SALES_KEYS } from '@/data/queries';
import { ds } from '@/data/source';
import type { CustomerDetail, InvoiceDetail, PickedCharge, Preferences, Product } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { emptyCustomer, formToCustomerInput } from '@/features/customers/customer-schema';
import { MakeRecurringButton } from '@/features/recurring/MakeRecurring';
import { useWriteLock } from '@/lib/write-lock';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { applyDateKey, formatDate } from '@/lib/dates';
import { defaultTermFor, dueDateForTerm } from '@/lib/terms';
import { formatMoney, parseMoney, SUB_CENT_WARNING } from '@/lib/money';
import { invoiceDepositProblems } from '@/features/deposits/deposit-logic';
import { useLocalStorage } from '@/lib/use-local-storage';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import {
  cellNumber,
  defaultNewInvoice,
  fmtCell,
  fromInvoiceDetail,
  invoiceSchema,
  lineCents,
  lineSubCent,
  newLine,
  subtotalFor,
  subtotalLine,
  toInvoiceInput,
  totalsFor,
  viewedLabel,
  withoutNoLinesError,
  type InvoiceValues,
} from './invoice-schema';
import { useInFlight } from '@/lib/use-in-flight';
import { useFreshPreferences } from '@/features/settings/use-fresh-preferences';
import { sq, SALES_DOC_KEYS } from '@/data/sales-docs-queries';
import type { DelayedTxn, SourceEstimate } from '@/data/sales-docs';
import { invoiceFromEstimate } from '@/features/estimates/estimate-schema';
import { pickedTotal } from '@/features/delayed/delayed-lines';
import {
  AddToInvoiceDrawer,
  PickedChargeRows,
  PickedDelayedRows,
} from '@/features/delayed/AddToInvoiceDrawer';
import { pickedChargesTotal, toBillableChargeInputs } from '@/features/delayed/billable-lines';
import { OnlinePaymentsSection, useOnlinePayments } from '@/features/portal/OnlinePaymentsSection';
import { ShareLinkDialog } from '@/features/portal/ShareLinkDialog';
import { Dialog } from '@/components/ui/dialog';
import { useCan } from '@/lib/permissions';
import { useAddProduct } from '@/features/products/useAddProduct';
import { canWriteOff, useCancelWriteOff, WriteOffDialog } from './WriteOffDialog';
import { markPendingSend, sentLabel, useSendPrint } from '@/features/send/use-send-print';

type SaveAction = 'send' | 'new' | 'close' | 'share';
/** M8 P9b: same wording as the engine's WRITEOFF_INVOICE_EDIT_REFUSED. */
const WRITTEN_OFF_EDIT_MESSAGE =
  'This invoice was written off as bad debt. Cancel the write-off first, then edit the invoice.';

const SAVE_LABELS: Record<SaveAction, string> = {
  send: 'Save and send',
  new: 'Save and new',
  close: 'Save and close',
  share: 'Save and share link',
};

/** Date input with QBO date keys (+/−, T, M/H, Y/R). */
export function DateField({
  id,
  value,
  onChange,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid?: boolean;
}) {
  return (
    <Input
      id={id}
      type="date"
      value={value}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        const next = applyDateKey(value, e.key);
        if (next) {
          e.preventDefault();
          onChange(next);
        }
      }}
    />
  );
}

/** New invoice (spec 3.0 + 3.1). `?customerId=` preselects the customer (Customers row action). */
export function InvoiceFormPage() {
  const search = useSearch({ strict: false }) as { customerId?: string; fromEstimate?: string };
  // G39: the number and message come from Settings → Sales.
  const fresh = useFreshPreferences();
  const terms = useQuery(q.paymentTerms());
  // ?fromEstimate= (B2 full conversion): prefill from the estimate, then save with from_estimate_id.
  const estimate = useQuery({
    ...sq.estimate(search.fromEstimate ?? ''),
    enabled: Boolean(search.fromEstimate),
  });
  const error = terms.error ?? estimate.error;
  if (error)
    return (
      <LoadError
        className="mt-10"
        error={error}
        onRetry={() => {
          void terms.refetch();
          if (search.fromEstimate) void estimate.refetch();
        }}
      />
    );
  if (!fresh.ready || !terms.data || (search.fromEstimate && !estimate.data))
    return <Loading label="Loading invoice…" />;
  const blank = defaultNewInvoice(fresh.prefs, new Date(), defaultTermFor(terms.data) ?? null);
  return (
    <InvoiceForm
      key={search.fromEstimate ? `from-${search.fromEstimate}` : 'new'}
      invoiceId={null}
      initial={estimate.data ? invoiceFromEstimate(estimate.data, blank) : blank}
      prefs={fresh.prefs}
      initialCustomerId={estimate.data?.customerId ?? search.customerId}
      fromEstimate={
        estimate.data ? { estimateId: estimate.data.id, estimateNo: estimate.data.estimateNo } : undefined
      }
    />
  );
}

/** Edit a saved invoice: `/invoices/$id`. */
export function InvoiceEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const invoice = useQuery(q.invoice(id));
  const terms = useQuery(q.paymentTerms());
  if (invoice.isError)
    return <LoadError className="mt-10" error={invoice.error} onRetry={() => void invoice.refetch()} />;
  if (!invoice.data || !terms.data) return <Loading label="Loading invoice…" />;
  return (
    <InvoiceForm key={id} invoiceId={id} initial={fromInvoiceDetail(invoice.data)} saved={invoice.data} />
  );
}

function InvoiceForm({
  invoiceId,
  initial,
  saved,
  prefs,
  initialCustomerId,
  fromEstimate,
}: {
  invoiceId: string | null;
  initial: InvoiceValues;
  saved?: InvoiceDetail;
  /** Settings → Sales, for a new invoice's number and message (G39). */
  prefs?: Preferences;
  initialCustomerId?: string;
  fromEstimate?: SourceEstimate;
}) {
  const locked = useWriteLock();
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const cf = useCustomFieldValues('SaleInvoice', invoiceId ?? undefined);
  const queryClient = useQueryClient();
  // The newest settings seen (save and new reads them again).
  const latestPrefs = useRef(prefs);
  const sample = useIsSampleData();
  const online = useOnlinePayments(invoiceId, !sample);
  const sendPrint = useSendPrint('invoice', invoiceId, saved?.invoiceNo ?? '', !sample);
  const shareSearch = useSearch({ strict: false }) as { share?: string };
  const [sharing, setSharing] = useState(Boolean(invoiceId) && shareSearch.share === '1' && !sample);
  // M8 P9b (G22) bad-debt write-off from the More menu.
  const [writingOff, setWritingOff] = useState(false);
  const mayWriteOff = useCan()('SaleInvoice', 'Writeoff');
  const cancelWriteOff = useCancelWriteOff(saved);
  const { data: customers = [] } = useQuery(q.customers());
  const { data: products = [] } = useQuery(q.products());
  const { data: taxRates = [] } = useQuery(q.taxRates());
  const { data: terms = [] } = useQuery(q.paymentTerms());
  const { data: recent = [] } = useQuery(q.invoices());
  // M7e: when the customer opened this invoice (the status itself never changes).
  const viewIds = saved ? [saved.id] : [];
  const { data: views } = useQuery({ ...q.invoiceViews(viewIds), enabled: Boolean(saved) && !sample });
  const viewed = saved ? viewedLabel(saved, views?.[0]) : null;
  const sendTerms = terms.length > 0 && !terms[0]?.builtin;
  const [lastAction, setLastAction] = useLocalStorage<SaveAction>('evenbooks.invoice.saveAction', 'send');
  const [showCc, setShowCc] = useState(false);
  const [cols, setCols] = useLocalStorage('evenbooks.invoice.columns', { serviceDate: false, sku: false });
  const files = useFormAttachments('SaleInvoice', invoiceId, saved?.attachments);
  const [serverError, setServerError] = useState<string | null>(null);
  const [customerDetail, setCustomerDetail] = useState<CustomerDetail | null>(null);
  // Deposit field (QBO "Deposit": money received with a new invoice), saved as a payment applied to it.
  const { data: depositAccounts = [] } = useQuery({ ...q.depositAccounts(), enabled: !invoiceId });
  const [depositText, setDepositText] = useState('');
  const [depositAccountId, setDepositAccountId] = useState('');
  const depositCents = invoiceId ? 0 : depositText.trim() ? (parseMoney(depositText) ?? -1) : 0;
  const modules = useQuery(sq.modules()).data;
  const source = useQuery({
    ...sq.sourceEstimate(invoiceId ?? ''),
    enabled: Boolean(invoiceId && modules?.estimates),
  }).data;
  const createdFrom = fromEstimate ?? source ?? null;
  // B3 "Add to invoice": picked delayed charges/credits, added as lines by the engine on save.
  const [picked, setPicked] = useState<DelayedTxn[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // M7-3b: picked billable expenses (cost + markup), added as lines by the engine on save.
  const [pickedCharges, setPickedCharges] = useState<PickedCharge[]>([]);
  // With picked extras the invoice needs no product line of its own (the engine writes their lines).
  const hasExtras = useRef(false);
  hasExtras.current = picked.length > 0 || pickedCharges.length > 0;
  const baseResolver = useMemo(() => zodResolver(invoiceSchema), []);

  const form = useForm<InvoiceValues>({
    resolver: async (values, ctx, opts) => {
      const r = await baseResolver(values, ctx, opts);
      return hasExtras.current ? withoutNoLinesError(r, values) : r;
    },
    defaultValues: initial,
    mode: 'onSubmit',
  });
  const { register, control, setValue, getValues, handleSubmit, reset, formState, setError } = form;
  const lines = useFieldArray({ control, name: 'lines', keyName: 'fieldKey' });
  const watched = useWatch({ control });
  const taxRate = taxRates.find((t) => t.id === watched.taxRateId)?.rate ?? 0;
  const totals = totalsFor(
    {
      lines: getValues('lines'),
      discountKind: watched.discountKind ?? 'percent',
      discountValue: watched.discountValue ?? '',
    },
    taxRate,
  );
  const customer = customers.find((c) => c.id === watched.customerId);
  // M8-FX slice 3: a foreign customer's invoice shows and sends its exchange rate.
  const fx = useDocumentFx({
    currency: customer?.currency,
    date: watched.invoiceDate,
    savedRate: saved?.exchangeRate,
  });
  const [fxShown, setFxShown] = useState(false);
  const paid = saved?.paid ?? 0;
  // M8 P9b: a written-off amount is no longer due, but it is not a payment: TotalsBlock shows it on its own row.
  const writtenOff = saved?.writtenOff?.amount ?? 0;
  const delayedTotal = pickedTotal(picked);
  const chargesTotal = pickedChargesTotal(pickedCharges);
  const extrasTotal = delayedTotal + chargesTotal;
  const balanceDue = totals.balanceDue - paid - writtenOff - Math.max(depositCents, 0) + extrasTotal;
  const billable = useQuery(q.billableSettings()).data;
  const unbilledCharges = useQuery({
    ...q.unbilledCharges(watched.customerId ?? ''),
    enabled: Boolean(billable?.enabled && watched.customerId),
  }).data;
  const openDelayed = useQuery({
    ...sq.openDelayed(watched.customerId ?? ''),
    enabled: Boolean(modules?.delayed && watched.customerId),
  }).data;
  // Picks belong to one customer: changing the customer drops them.
  useEffect(() => {
    setPicked((p) => (p.length && p[0]!.customerId !== watched.customerId ? [] : p));
    setPickedCharges((p) => (p.length && p[0]!.charge.customerId !== watched.customerId ? [] : p));
  }, [watched.customerId]);
  const profile = customerDetail && customerDetail.id === watched.customerId ? customerDetail.profile : null;
  const overCredit =
    profile?.availableCredit !== null && profile?.availableCredit !== undefined
      ? totals.total - (saved?.total ?? 0) > profile.availableCredit
      : false;

  // Terms → due date (editing the due date by hand is still allowed).
  const onTermsChange = (termId: string) => {
    setValue('termId', termId, { shouldDirty: true });
    const term = terms.find((t) => t.id === termId);
    if (term) setValue('dueDate', dueDateForTerm(getValues('invoiceDate'), term), { shouldDirty: true });
  };

  const pickCustomer = async (id: string) => {
    const c = customers.find((x) => x.id === id);
    setValue('customerId', id, { shouldDirty: true, shouldValidate: formState.isSubmitted });
    if (!c) return;
    // Picking a customer fills email, billing address and terms (spec 3.0 defaults).
    setValue('email', c.email ?? '');
    setValue(
      'billingAddress',
      [c.company && c.company !== c.displayName ? c.company : c.displayName, c.billingAddress]
        .filter(Boolean)
        .join('\n'),
    );
    // The customer's terms, tax exemption and credit limit live on the full record (A4 profile).
    let detail: CustomerDetail | null = null;
    try {
      detail = await queryClient.fetchQuery(q.customer(id));
    } catch {
      detail = null;
    }
    setCustomerDetail(detail);
    // Customer terms, else company terms, else Net 30. A saved invoice keeps its own terms and due date.
    if (!invoiceId) {
      const term = defaultTermFor(terms, detail?.profile?.termId ?? c.termId);
      if (term) onTermsChange(term.id);
      else setValue('termId', '', { shouldDirty: true });
    }
    // QBO manual sales tax: a tax-exempt customer starts with no sales tax.
    if (detail?.profile?.taxExempt) setValue('taxRateId', '', { shouldDirty: true });
  };

  // Customers row action: /invoices/new?customerId=… preselects once the list has loaded.
  const [preselected, setPreselected] = useState(false);
  useEffect(() => {
    if (!preselected && initialCustomerId && customers.some((c) => c.id === initialCustomerId)) {
      setPreselected(true);
      void pickCustomer(initialCustomerId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, initialCustomerId, preselected]);

  // Edit: load the customer record for credit-limit and tax-exempt hints.
  useEffect(() => {
    if (saved)
      void queryClient.fetchQuery(q.customer(saved.customerId)).then(setCustomerDetail, () => undefined);
  }, [saved, queryClient]);

  const close = () => {
    if (formState.isDirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    if (window.history.length > 1) router.history.back();
    else void navigate({ to: '/invoices' });
  };

  const inFlight = useInFlight();
  const save = inFlight((action: SaveAction | 'save') =>
    handleSubmit(async (values) => {
      setServerError(null);
      // M8 P9b: the engine refuses to edit a written-off invoice (its write-off entry would go stale).
      if (saved?.writtenOff) {
        setServerError(WRITTEN_OFF_EDIT_MESSAGE);
        return;
      }
      if (fx.problem) {
        setFxShown(true);
        setServerError(fx.problem);
        return;
      }
      const depositTo = depositAccountId || depositAccounts[0]?.id || '';
      const depositProblem = invoiceDepositProblems(totals.total, depositCents, depositTo) ?? cf.check();
      if (depositProblem) {
        setServerError(depositProblem);
        return;
      }
      let result: { id: string; invoiceNo: string };
      try {
        result = await ds().saveInvoice(invoiceId, {
          ...toInvoiceInput(values, { sendTerms }),
          ...(fromEstimate && !invoiceId ? { fromEstimateId: fromEstimate.estimateId } : {}),
          ...(picked.length ? { delayedTransactionIds: picked.map((t) => t.id) } : {}),
          ...(pickedCharges.length ? { billableCharges: toBillableChargeInputs(pickedCharges) } : {}),
          attachments: files.keys(),
          ...fx.input,
        });
      } catch (err) {
        if (err instanceof ApiError) {
          for (const [field, message] of Object.entries(err.fieldErrors)) {
            if (field === 'lines') setError('lines.root' as 'lines', { message });
            else if (field in values) setError(field as keyof InvoiceValues, { message });
          }
        }
        setServerError(errorMessage(err));
        return;
      }
      await files.afterSave(result.id);
      const cfError = await cf.save(result.id);
      let depositFailed: string | null = null;
      if (depositCents > 0) {
        try {
          await ds().savePayment({
            customerId: values.customerId,
            paymentDate: values.invoiceDate,
            amount: depositCents,
            referenceNo: '',
            depositAccountId: depositTo,
            memo: `Deposit on invoice ${result.invoiceNo}`,
            entries: [{ invoiceId: result.id, amount: depositCents }],
            ...fx.input,
          });
        } catch (err) {
          depositFailed = errorMessage(err);
        }
      }
      let optionsFailed: string | null = null;
      try {
        await online.persist(result.id);
      } catch (err) {
        optionsFailed = errorMessage(err);
      }
      await Promise.all(
        [...SALES_KEYS, ...SALES_DOC_KEYS].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      setPicked([]);
      setPickedCharges([]);
      if (optionsFailed)
        toast(`Invoice saved, but its online payment options were not: ${optionsFailed}`, 'info');
      if (action !== 'save') setLastAction(action);
      const no = result.invoiceNo;
      if (depositFailed) {
        // The invoice is saved; never lose that. Open it so the user can receive the deposit as a payment.
        toast(`Invoice ${no} saved, but the deposit was not recorded: ${depositFailed}`, 'info');
        setDepositText('');
        void navigate({ to: '/invoices/$id', params: { id: result.id }, replace: true });
        return;
      }
      setDepositText('');
      if (cfError) {
        // The invoice is saved; stay on it (the custom fields block keeps the values and offers a retry).
        toast(`Invoice ${no} saved. ${cfError}`, 'error');
        if (invoiceId) reset(values);
        else void navigate({ to: '/invoices/$id', params: { id: result.id }, replace: true });
        return;
      }
      const total = formatMoney(totals.total, { symbol: true });
      if (sample) {
        if (action === 'send') toast(`Invoice ${no} saved (${total}). Sending is simulated in this preview.`);
        else if (action === 'share') toast(`Invoice ${no} saved. Share link copied (simulated).`);
        else toast(`Invoice ${no} saved (${total}). Sample data: nothing was sent to the server.`);
      } else if (action === 'send') {
        toast(`Invoice ${no} saved (${total}).`);
        // An existing invoice opens the email dialog now; a new one opens it on its own page after the redirect.
        if (invoiceId) sendPrint.openSend();
        else markPendingSend('invoice', result.id);
      } else {
        toast(`Invoice ${no} saved (${total}).`);
      }
      if (action === 'new') {
        if (invoiceId) void navigate({ to: '/invoices/new' });
        else {
          // The engine moved the next number on; read it again for the blank form.
          // If that read fails, keep the last settings (default message) but leave the number for the engine.
          const next = await queryClient
            .fetchQuery({ ...q.preferences(), staleTime: 0 })
            .catch(() =>
              latestPrefs.current ? { ...latestPrefs.current, invoiceAutoNumber: false } : undefined,
            );
          latestPrefs.current = next;
          reset(defaultNewInvoice(next, new Date(), defaultTermFor(terms) ?? null));
          files.reset([]);
        }
      } else if (action === 'close') {
        void navigate({ to: '/invoices' });
      } else if (action === 'share' && !sample) {
        if (invoiceId) {
          reset(values);
          setSharing(true);
        } else {
          void navigate({
            to: '/invoices/$id',
            params: { id: result.id },
            search: { share: '1' },
            replace: true,
          });
        }
      } else if (!invoiceId) {
        // Further saves edit the invoice just created.
        void navigate({ to: '/invoices/$id', params: { id: result.id }, replace: true });
      } else {
        reset(values);
      }
    })(),
  );

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  /** "+ Add new" in the customer picker: quick-create with the typed name (spec 3.1). */
  const quickCreateCustomer = async (name: string) => {
    const displayName = name.trim();
    if (!displayName) {
      toast('Type the new customer’s name first, then choose + Add new.', 'info');
      return;
    }
    try {
      const currency = await queryClient.fetchQuery(q.baseCurrency());
      const { id } = await ds().saveCustomer(
        null,
        formToCustomerInput({ ...emptyCustomer(currency), displayName }),
        // Quick-create has no profile fields, so it never writes an A4 profile.
        { saveProfile: false },
      );
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
      await queryClient.fetchQuery(q.customers());
      setValue('customerId', id, { shouldDirty: true, shouldValidate: formState.isSubmitted });
      toast(`Customer “${displayName}” added.`);
    } catch (err) {
      setServerError(errorMessage(err));
    }
  };

  // Array-level errors land on `lines.root` (field-array convention of the zod resolver) or on `lines`.
  const linesErrors = formState.errors.lines as { message?: string; root?: { message?: string } } | undefined;
  const linesError = linesErrors?.root?.message ?? linesErrors?.message;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      onSubmit={(e) => {
        e.preventDefault();
        void save('save');
      }}
      noValidate
      aria-label="Invoice"
    >
      {/* Title bar */}
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <FileText className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">
          Invoice{' '}
          <span className="num font-normal text-muted">
            {watched.invoiceNo ? `#${watched.invoiceNo}` : invoiceId ? '' : '(new)'}
          </span>
        </h1>
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        {viewed ? (
          <span className="text-sm text-muted" title={viewed.title} data-testid="invoice-viewed">
            {viewed.header}
          </span>
        ) : null}
        {sendPrint.sent ? (
          <Badge tone="positive" title={`To ${sendPrint.sent.sentTo}`}>
            {sentLabel(sendPrint.sent.sentAt)}
          </Badge>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Popover>
            <PopoverTrigger
              className="rounded-full p-2 text-muted hover:bg-surface-hover"
              aria-label="Recent invoices"
              title="Recent invoices"
            >
              <History className="size-5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-1">
              <p className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
                Recent invoices
              </p>
              {recent.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-muted">No invoices yet.</p>
              ) : null}
              {recent.slice(0, 5).map((r) => (
                <Link
                  key={r.id}
                  to="/invoices/$id"
                  params={{ id: r.id }}
                  className="flex justify-between rounded-sm px-2 py-1.5 text-sm hover:bg-surface-hover"
                >
                  <span>
                    <span className="num text-muted">{r.invoiceNo}</span> {r.customerName}
                  </span>
                  <span className="num">{formatMoney(r.total, { symbol: true })}</span>
                </Link>
              ))}
            </PopoverContent>
          </Popover>
          <Popover>
            <PopoverTrigger
              className="rounded-full p-2 text-muted hover:bg-surface-hover"
              aria-label="Form settings"
              title="Form settings"
            >
              <Settings className="size-5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60">
              <p className="mb-2 text-sm font-semibold">Columns</p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={cols.serviceDate}
                  onCheckedChange={(v) => setCols({ ...cols, serviceDate: v === true })}
                />{' '}
                Service date
              </label>
              <label className="mt-1.5 flex items-center gap-2 text-sm">
                <Checkbox checked={cols.sku} onCheckedChange={(v) => setCols({ ...cols, sku: v === true })} />{' '}
                SKU
              </label>
            </PopoverContent>
          </Popover>
          <button
            type="button"
            className="rounded-full p-2 text-muted hover:bg-surface-hover"
            aria-label="Help"
          >
            <CircleHelp className="size-5" />
          </button>
          <button
            type="button"
            className="rounded-full p-2 text-muted hover:bg-surface-hover"
            aria-label="Close"
            onClick={close}
          >
            <X className="size-5" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1360px] px-6 py-5">
          {createdFrom ? (
            <div className="mb-4 rounded-md border border-border bg-surface px-4 py-2 text-sm" role="status">
              Created from{' '}
              <Link
                to="/estimates/$id"
                params={{ id: createdFrom.estimateId }}
                className="text-primary hover:underline"
              >
                estimate {createdFrom.estimateNo}
              </Link>
              .
            </div>
          ) : null}
          {(openDelayed && openDelayed.length > 0) || (unbilledCharges && unbilledCharges.length > 0) ? (
            <div className="mb-4 flex items-center justify-between rounded-md border border-border bg-surface px-4 py-2 text-sm">
              <span>
                {openDelayed && openDelayed.length > 0 ? (
                  <>
                    This customer has {openDelayed.length} open delayed{' '}
                    {openDelayed.length === 1 ? 'charge or credit' : 'charges or credits'}.{' '}
                  </>
                ) : null}
                {unbilledCharges && unbilledCharges.length > 0 ? (
                  <>
                    {unbilledCharges.length} billable{' '}
                    {unbilledCharges.length === 1 ? 'expense is' : 'expenses are'} ready to invoice.
                  </>
                ) : null}
              </span>
              <Button size="sm" onClick={() => setDrawerOpen(true)}>
                Add to invoice
              </Button>
            </div>
          ) : null}
          {/* Header: who top-left, balance due top-right */}
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="customer">Customer</Label>
                <Combobox
                  id="customer"
                  ariaLabel="Customer"
                  placeholder="Choose a customer"
                  options={customers
                    .filter((c) => c.active)
                    .map((c) => ({ value: c.id, label: c.displayName, sub: c.company }))}
                  value={watched.customerId ?? ''}
                  onChange={(id) => void pickCustomer(id)}
                  onAddNew={(t) => {
                    void quickCreateCustomer(t);
                  }}
                  invalid={Boolean(formState.errors.customerId)}
                />
                {formState.errors.customerId ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.customerId.message}</p>
                ) : null}
              </div>
              <div className="w-72">
                <Label htmlFor="email">Customer email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="Use commas between addresses"
                  aria-invalid={Boolean(formState.errors.email)}
                  {...register('email')}
                />
                <div className="mt-1 flex items-center justify-between">
                  {formState.errors.email ? (
                    <p className="text-xs text-danger">{formState.errors.email.message}</p>
                  ) : (
                    <span />
                  )}
                  {sample ? (
                    <button
                      type="button"
                      className="text-xs text-primary hover:underline"
                      onClick={() => setShowCc(!showCc)}
                    >
                      Cc/Bcc
                    </button>
                  ) : null}
                </div>
                {showCc ? (
                  <div className="mt-1 space-y-2">
                    <Input aria-label="Cc" placeholder="Cc" {...register('cc')} />
                    <Input aria-label="Bcc" placeholder="Bcc" {...register('bcc')} />
                  </div>
                ) : null}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Balance due</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(balanceDue, { symbol: true })}
              </p>
              {saved && saved.balance > 0 && !locked ? (
                <Link
                  to="/receive-payment"
                  search={{ customerId: saved.customerId, invoiceId: saved.id }}
                  className="mt-1 inline-block rounded-sm bg-primary px-3 py-1 text-sm font-medium text-primary-fg hover:opacity-90"
                >
                  Receive payment
                </Link>
              ) : null}
              {saved?.writtenOff ? (
                <Badge
                  tone="warning"
                  data-testid="invoice-written-off"
                  title={`On ${formatDate(saved.writtenOff.date)}`}
                >
                  Written off{' '}
                  <span className="num">{formatMoney(saved.writtenOff.amount, { symbol: true })}</span>
                </Badge>
              ) : saved && saved.total > 0 && saved.balance <= 0 ? (
                <Badge tone="positive">Paid</Badge>
              ) : null}
              {overCredit ? (
                <p className="mt-1 text-xs font-medium text-warning" role="status">
                  This invoice takes the customer over their credit limit.
                </p>
              ) : null}
              {customer && customer.openBalance > 0 ? (
                <p className="text-xs text-muted">
                  Customer open balance{' '}
                  <span className="num">{formatMoney(customer.openBalance, { symbol: true })}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[18rem_1fr]">
            <div>
              <Label htmlFor="billing">Billing address</Label>
              <Textarea id="billing" rows={4} {...register('billingAddress')} />
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
              <div>
                <Label htmlFor="terms">Terms</Label>
                <Select
                  id="terms"
                  value={watched.termId ?? ''}
                  onChange={(e) => onTermsChange(e.target.value)}
                >
                  <option value="">—</option>
                  {terms
                    .filter((t) => t.active || t.id === watched.termId)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="invoiceDate">Invoice date</Label>
                <DateField
                  id="invoiceDate"
                  value={watched.invoiceDate ?? ''}
                  onChange={(v) => {
                    setValue('invoiceDate', v, { shouldDirty: true });
                    const term = terms.find((t) => t.id === getValues('termId'));
                    if (term) setValue('dueDate', dueDateForTerm(v, term), { shouldDirty: true });
                  }}
                />
              </div>
              <div>
                <Label htmlFor="dueDate">Due date</Label>
                <DateField
                  id="dueDate"
                  value={watched.dueDate ?? ''}
                  invalid={Boolean(formState.errors.dueDate)}
                  onChange={(v) => setValue('dueDate', v, { shouldDirty: true })}
                />
                {formState.errors.dueDate ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.dueDate.message}</p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="invoiceNo">Invoice no.</Label>
                <Input
                  id="invoiceNo"
                  className="num"
                  placeholder={sample ? undefined : 'Automatic'}
                  aria-invalid={Boolean(formState.errors.invoiceNo)}
                  {...register('invoiceNo')}
                />
                {formState.errors.invoiceNo ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.invoiceNo.message}</p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="poNumber">P.O. number</Label>
                <Input id="poNumber" {...register('poNumber')} />
              </div>
              {sample ? (
                <>
                  <div>
                    <Label htmlFor="salesRep">Sales rep</Label>
                    <Input id="salesRep" {...register('salesRep')} />
                  </div>
                  <div className="col-span-2 sm:col-span-4 lg:col-span-6">
                    <Label htmlFor="tags">Tags</Label>
                    <Input id="tags" placeholder="Type a tag name" {...register('tags')} />
                  </div>
                </>
              ) : null}
            </div>
            <CustomFieldsBlock state={cf} />
          </div>

          <ForeignCurrencyFields
            fx={fx}
            total={totals.total + extrasTotal}
            showError={fxShown}
            className="mb-4"
          />
          <LineGrid form={form} lines={lines} products={products} cols={cols} />
          {linesError ? <p className="mt-1 text-xs text-danger">{linesError}</p> : null}
          <PickedDelayedRows
            picked={picked}
            onRemove={(id) => setPicked(picked.filter((t) => t.id !== id))}
          />
          <PickedChargeRows
            picked={pickedCharges}
            onRemove={(id) => setPickedCharges(pickedCharges.filter((p) => p.charge.id !== id))}
          />
          <AddToInvoiceDrawer
            open={drawerOpen}
            onOpenChange={setDrawerOpen}
            available={openDelayed ?? []}
            picked={picked}
            onChange={setPicked}
            charges={unbilledCharges ?? []}
            pickedCharges={pickedCharges}
            onChargesChange={setPickedCharges}
            defaultMarkupPercent={billable?.defaultMarkupPercent ?? 0}
          />

          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => lines.append([newLine(), newLine(), newLine(), newLine()])}>
              Add lines
            </Button>
            <Button size="sm" onClick={() => lines.replace([newLine(), newLine()])}>
              Clear all lines
            </Button>
            <Button size="sm" onClick={() => lines.append(subtotalLine())}>
              Add subtotal
            </Button>
          </div>

          {/* Footer: messages + attachments left, totals right */}
          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_380px]">
            <div className="space-y-4">
              <div>
                <Label htmlFor="msgInvoice">Message on invoice</Label>
                <Textarea
                  id="msgInvoice"
                  rows={3}
                  placeholder="Shown on the invoice the customer sees."
                  {...register('messageOnInvoice')}
                />
              </div>
              {sample ? (
                <div>
                  <Label htmlFor="msgStatement">Message on statement</Label>
                  <Textarea
                    id="msgStatement"
                    rows={3}
                    placeholder="Shown as this invoice's description on customer statements"
                    {...register('messageOnStatement')}
                  />
                </div>
              ) : null}
              <AttachmentsBox files={files.files} onChange={files.setFiles} />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <TotalsBlock
                form={form}
                totals={totals}
                taxRates={taxRates}
                paid={paid}
                writtenOff={writtenOff}
                deposit={
                  invoiceId
                    ? undefined
                    : {
                        text: depositText,
                        setText: setDepositText,
                        cents: depositCents,
                        accountId: depositAccountId || depositAccounts[0]?.id || '',
                        setAccountId: setDepositAccountId,
                        accounts: depositAccounts,
                      }
                }
              />
              {picked.length || pickedCharges.length ? (
                <p className="text-right text-sm" role="status">
                  {picked.length && pickedCharges.length
                    ? 'Delayed charges, credits and billable expenses'
                    : picked.length
                      ? 'Delayed charges and credits'
                      : 'Billable expenses'}{' '}
                  <span className="num font-medium">{formatMoney(extrasTotal, { symbol: true })}</span> are
                  added on save (total{' '}
                  <span className="num" data-testid="invoice-total-with-extras">
                    {formatMoney(totals.total + extrasTotal, { symbol: true })}
                  </span>
                  ).
                </p>
              ) : null}
              {!sample && totals.discount > 0 && totals.tax > 0 ? (
                <p className="text-xs text-warning" role="status">
                  The engine taxes lines before the discount, so the saved tax and total can be higher than
                  shown here (a known issue).
                </p>
              ) : null}
            </div>
          </div>
          <div className="pb-8">
            <OnlinePaymentsSection state={online} />
          </div>
        </div>
      </div>
      {sendPrint.dialog}
      {saved ? (
        <Dialog open={writingOff} onOpenChange={setWritingOff}>
          {writingOff ? <WriteOffDialog invoice={saved} onDone={() => setWritingOff(false)} /> : null}
        </Dialog>
      ) : null}
      {sharing && invoiceId ? (
        <ShareLinkDialog
          target={{ kind: 'invoice', id: invoiceId, label: saved?.invoiceNo ?? '' }}
          onClose={() => setSharing(false)}
        />
      ) : null}

      {/* Sticky dark footer bar */}
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="footer"
          onClick={() => {
            if (!formState.isDirty || window.confirm('Clear this invoice?')) {
              reset(initial);
              files.reset(invoiceId ? undefined : []);
            }
          }}
        >
          Clear
        </Button>
        <div className="mx-auto flex items-center gap-1">
          <Button
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            onClick={() => {
              if (sample) toast('Sample data: printing is simulated in this preview.', 'info');
              else if (!invoiceId || formState.isDirty)
                toast('Save the invoice first, then print or preview it.', 'info');
              else void sendPrint.printPreview();
            }}
          >
            Print or Preview
          </Button>
          {invoiceId && !sample ? (
            <Button
              variant="ghost"
              className="text-footer-bar-fg hover:bg-white/10"
              onClick={() => setSharing(true)}
            >
              Share link
            </Button>
          ) : null}
          <MakeRecurringButton
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            txnLabel="Invoice"
            defaultName={customers.find((c) => c.id === watched.customerId)?.displayName ?? ''}
            buildSource={async () => {
              setServerError(null);
              if (!(await form.trigger())) return null;
              return { txnType: 'invoice', input: toInvoiceInput(getValues(), { sendTerms }) };
            }}
          />
          <Button
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            onClick={() =>
              void navigate({
                to: '/settings/forms/$id',
                params: { id: 'default' },
                search: { type: 'SaleInvoice' },
              })
            }
          >
            Customize
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="text-footer-bar-fg hover:bg-white/10"
                disabled={!mayWriteOff || !(canWriteOff(saved) || saved?.writtenOff)}
              >
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {canWriteOff(saved) ? (
                <DropdownMenuItem
                  onSelect={() => {
                    if (formState.isDirty)
                      toast('Save your changes first, then write off the invoice.', 'info');
                    else setWritingOff(true);
                  }}
                >
                  Write off
                </DropdownMenuItem>
              ) : null}
              {saved?.writtenOff ? (
                <DropdownMenuItem onSelect={() => void cancelWriteOff()}>Cancel write-off</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Button variant="footer" type="submit" disabled={formState.isSubmitting}>
          Save
        </Button>
        <div className="flex">
          <Button
            variant="footer-primary"
            className="rounded-r-none"
            onClick={() => void save(lastAction)}
            disabled={formState.isSubmitting}
          >
            {SAVE_LABELS[lastAction]}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="footer-primary"
                className="rounded-l-none border-l border-white/30 px-2"
                aria-label="More save options"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {(Object.keys(SAVE_LABELS) as SaveAction[])
                .filter((a) => a !== lastAction)
                .map((a) => (
                  <DropdownMenuItem key={a} onSelect={() => void save(a)}>
                    {SAVE_LABELS[a]}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </form>
  );
}

type Form = UseFormReturn<InvoiceValues>;

export function LineGrid({
  form,
  lines,
  products,
  cols,
}: {
  form: Form;
  lines: ReturnType<typeof useFieldArray<InvoiceValues, 'lines', 'fieldKey'>>;
  products: Product[];
  cols: { serviceDate: boolean; sku: boolean };
}) {
  const { register, setValue, getValues, control } = form;
  const values = useWatch({ control, name: 'lines' });
  const productOptions = useMemo(
    () => products.map((p) => ({ value: p.id, label: p.name, sub: p.sku })),
    [products],
  );

  // Typing in the last row adds a new blank row (QBO grid behaviour).
  const touchRow = (index: number) => {
    if (index === getValues('lines').length - 1) lines.append(newLine(), { shouldFocus: false });
  };

  const recalc = (index: number, changed: 'qty' | 'rate' | 'amount') => {
    const l = getValues(`lines.${index}`);
    const qty = cellNumber(l.qty);
    const rate = cellNumber(l.rate);
    const amount = cellNumber(l.amount);
    if (changed === 'amount') {
      // Editing Amount back-computes Rate.
      if (amount !== null && qty) setValue(`lines.${index}.rate`, fmtCell(amount / qty, 4));
    } else if (qty !== null && rate !== null) {
      setValue(
        `lines.${index}.amount`,
        fmtCell(lineCents({ ...l, qty: String(qty), rate: String(rate) }) / 100),
      );
    } else if (rate !== null && qty === null && changed === 'rate') {
      setValue(`lines.${index}.qty`, '1');
      setValue(`lines.${index}.amount`, fmtCell(rate));
    }
  };

  /** QuickMath on blur: evaluate the expression in place. */
  const quickMath = (index: number, field: 'qty' | 'rate' | 'amount') => {
    const raw = getValues(`lines.${index}.${field}`);
    if (!raw) return;
    const n = cellNumber(raw);
    if (n === null) return;
    setValue(`lines.${index}.${field}`, fmtCell(n, field === 'amount' ? 2 : 4), { shouldDirty: true });
    recalc(index, field);
  };

  const pickProduct = (index: number, id: string) => {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    setValue(`lines.${index}.productId`, id, { shouldDirty: true });
    setValue(`lines.${index}.description`, p.description);
    setValue(`lines.${index}.rate`, fmtCell(p.rate / 100, 4));
    setValue(`lines.${index}.taxable`, p.taxable);
    if (!getValues(`lines.${index}.qty`)) setValue(`lines.${index}.qty`, '1');
    recalc(index, 'rate');
    touchRow(index);
  };
  // "+ Add new" in the picker: make the item in a dialog over this form, then put it on the line.
  const { addNew, dialog: addProductDialog } = useAddProduct(products, pickProduct);

  const cellInput =
    'h-8 w-full rounded-sm border border-transparent bg-transparent px-1.5 text-sm outline-none hover:border-border-strong focus:border-primary focus:bg-surface';
  const th = 'h-9 px-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted';

  return (
    <div className="mt-6 relative overflow-x-auto rounded-md border border-border bg-surface">
      {addProductDialog}
      <table className="w-full min-w-[960px] border-collapse text-sm" aria-label="Product or service lines">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th className={cn(th, 'w-14 pl-3')}>#</th>
            {cols.serviceDate ? <th className={cn(th, 'w-36')}>Service date</th> : null}
            <th className={cn(th, 'w-56')}>Product/Service</th>
            {cols.sku ? <th className={cn(th, 'w-24')}>SKU</th> : null}
            <th className={th}>Description</th>
            <th className={cn(th, 'w-20 text-right')}>Qty</th>
            <th className={cn(th, 'w-28 text-right')}>Rate</th>
            <th className={cn(th, 'w-32 text-right')}>Amount</th>
            <th className={cn(th, 'w-14 text-center')}>Tax</th>
            <th className="w-10" aria-label="Delete" />
          </tr>
        </thead>
        <tbody>
          {lines.fields.map((field, index) => {
            const l = values?.[index];
            if (field.kind === 'subtotal') {
              return (
                <tr key={field.fieldKey} className="border-b border-border bg-surface-2">
                  <td className="pl-3 text-muted">
                    <span className="inline-flex items-center gap-1">
                      <GripVertical className="size-4 text-subtle" aria-hidden />
                      {index + 1}
                    </span>
                  </td>
                  <td
                    colSpan={(cols.serviceDate ? 1 : 0) + (cols.sku ? 1 : 0) + 4}
                    className="px-1.5 py-1.5 text-right font-semibold"
                  >
                    Subtotal
                  </td>
                  <td className="num px-1.5 text-right font-semibold">
                    {formatMoney(subtotalFor(getValues('lines'), index), { symbol: true })}
                  </td>
                  <td />
                  <td className="text-center">
                    <button
                      type="button"
                      aria-label={`Delete line ${index + 1}`}
                      onClick={() => lines.remove(index)}
                      className="rounded-sm p-1 text-muted hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            }
            const product = products.find((p) => p.id === l?.productId);
            return (
              <tr
                key={field.fieldKey}
                className="border-b border-border last:border-b-0 hover:bg-surface-hover/60 focus-within:bg-primary-soft/40"
              >
                <td className="pl-3 text-muted">
                  <span className="inline-flex items-center gap-1">
                    <GripVertical className="size-4 cursor-grab text-subtle" aria-hidden />
                    <span className="num">{index + 1}</span>
                  </span>
                </td>
                {cols.serviceDate ? (
                  <td className="px-0.5 py-0.5">
                    <input
                      type="date"
                      aria-label={`Service date, line ${index + 1}`}
                      className={cellInput}
                      {...register(`lines.${index}.serviceDate`, { onChange: () => touchRow(index) })}
                    />
                  </td>
                ) : null}
                <td className="px-0.5 py-0.5">
                  <Combobox
                    ariaLabel={`Product or service, line ${index + 1}`}
                    options={productOptions}
                    value={l?.productId ?? ''}
                    onChange={(id) => pickProduct(index, id)}
                    onAddNew={addNew ? () => addNew(index) : undefined}
                    inputClassName="border-transparent bg-transparent shadow-none hover:border-border-strong"
                  />
                </td>
                {cols.sku ? <td className="px-1.5 text-muted">{product?.sku ?? ''}</td> : null}
                <td className="px-0.5 py-0.5">
                  <input
                    aria-label={`Description, line ${index + 1}`}
                    className={cellInput}
                    {...register(`lines.${index}.description`, { onChange: () => touchRow(index) })}
                  />
                </td>
                {(['qty', 'rate', 'amount'] as const).map((f) => (
                  <td key={f} className="px-0.5 py-0.5">
                    <input
                      inputMode="decimal"
                      aria-label={`${f === 'qty' ? 'Quantity' : f === 'rate' ? 'Rate' : 'Amount'}, line ${index + 1}`}
                      className={cn(cellInput, 'num text-right')}
                      {...register(`lines.${index}.${f}`, {
                        onChange: () => {
                          touchRow(index);
                          if (/^[\d.,]*$/.test(getValues(`lines.${index}.${f}`))) recalc(index, f);
                        },
                        onBlur: () => quickMath(index, f),
                      })}
                    />
                    {f === 'amount' && l && lineSubCent(l) ? (
                      <span
                        role="note"
                        className="block px-1 text-right text-[11px] text-warning"
                        title={SUB_CENT_WARNING}
                      >
                        Fraction of a cent
                      </span>
                    ) : null}
                  </td>
                ))}
                <td className="text-center">
                  <Checkbox
                    aria-label={`Taxable, line ${index + 1}`}
                    checked={Boolean(l?.taxable)}
                    onCheckedChange={(v) =>
                      setValue(`lines.${index}.taxable`, v === true, { shouldDirty: true })
                    }
                  />
                </td>
                <td className="text-center">
                  <button
                    type="button"
                    aria-label={`Delete line ${index + 1}`}
                    onClick={() =>
                      lines.fields.length > 1 ? lines.remove(index) : lines.replace([newLine()])
                    }
                    className="rounded-sm p-1 text-muted hover:text-danger"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function TotalsBlock({
  form,
  totals,
  taxRates,
  paid,
  writtenOff = 0,
  deposit,
}: {
  form: Form;
  totals: ReturnType<typeof totalsFor>;
  taxRates: { id: string; label: string; rate: number }[];
  paid: number;
  /** M8 P9b: the open balance written off as bad debt (not a payment). */
  writtenOff?: number;
  /** New invoices only: the Deposit field and its Deposit to account. */
  deposit?: {
    text: string;
    setText: (v: string) => void;
    cents: number;
    accountId: string;
    setAccountId: (v: string) => void;
    accounts: { id: string; name: string }[];
  };
}) {
  const { register, control } = form;
  // Controlled: the options load asynchronously, so an uncontrolled select would show the first option.
  const taxRateId = useWatch({ control, name: 'taxRateId' });
  const row = 'flex items-center justify-between gap-3 py-1.5';
  return (
    <dl className="self-start rounded-md border border-border bg-surface px-4 py-3 text-sm">
      <div className={row}>
        <dt className="font-medium">Subtotal</dt>
        <dd className="num">{formatMoney(totals.subtotal, { symbol: true })}</dd>
      </div>
      <div className={row}>
        <dt className="flex items-center gap-2">
          <span className="sr-only">Discount type</span>
          <Select aria-label="Discount type" className="h-7 w-44" {...register('discountKind')}>
            <option value="percent">Discount percent</option>
            <option value="value">Discount value</option>
          </Select>
          <Input
            aria-label="Discount"
            className="num h-7 w-20 text-right"
            inputMode="decimal"
            aria-invalid={Boolean(form.formState.errors.discountValue)}
            {...register('discountValue')}
          />
        </dt>
        <dd className="num">
          {totals.discount
            ? formatMoney(-totals.discount, { symbol: true })
            : formatMoney(0, { symbol: true })}
        </dd>
      </div>
      {form.formState.errors.discountValue ? (
        <p className="-mt-1 pb-1 text-right text-xs text-danger">
          {form.formState.errors.discountValue.message}
        </p>
      ) : null}
      <div className={row}>
        <dt className="text-muted">Taxable subtotal</dt>
        <dd className="num text-muted">{formatMoney(totals.taxableSubtotal, { symbol: true })}</dd>
      </div>
      <div className={row}>
        <dt className="flex items-center gap-2">
          <Select
            aria-label="Sales tax rate"
            className="h-7 w-48"
            value={taxRateId}
            onChange={(e) => form.setValue('taxRateId', e.target.value, { shouldDirty: true })}
          >
            {taxRates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </dt>
        <dd className="num">{formatMoney(totals.tax, { symbol: true })}</dd>
      </div>
      <div className={cn(row, 'mt-1 border-t border-border pt-2.5')}>
        <dt className="font-semibold">Total</dt>
        <dd className="num font-semibold">{formatMoney(totals.total, { symbol: true })}</dd>
      </div>
      {deposit ? (
        <div className={row}>
          <dt className="flex items-center gap-2">
            <span>Deposit</span>
            <Select
              aria-label="Deposit to"
              className="h-7 w-40"
              value={deposit.accountId}
              onChange={(e) => deposit.setAccountId(e.target.value)}
            >
              {deposit.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </dt>
          <dd>
            <Input
              aria-label="Deposit"
              className="num h-7 w-28 text-right"
              inputMode="decimal"
              value={deposit.text}
              aria-invalid={deposit.cents < 0}
              onChange={(e) => deposit.setText(e.target.value)}
              onBlur={() => {
                const c = parseMoney(deposit.text);
                if (c !== null) deposit.setText(c ? formatMoney(c) : '');
              }}
            />
          </dd>
        </div>
      ) : null}
      {paid > 0 ? (
        <div className={row}>
          <dt className="text-muted">Payments received</dt>
          <dd className="num text-muted">{formatMoney(-paid, { symbol: true })}</dd>
        </div>
      ) : null}
      {writtenOff > 0 ? (
        <div className={row} data-testid="totals-written-off">
          <dt className="text-muted">Written off as bad debt</dt>
          <dd className="num text-muted">{formatMoney(-writtenOff, { symbol: true })}</dd>
        </div>
      ) : null}
      <div className={cn(row, 'border-t border-border pt-2.5 text-base')}>
        <dt className="font-semibold">Balance due</dt>
        <dd className="num font-semibold">
          {formatMoney(totals.balanceDue - paid - writtenOff - Math.max(deposit?.cents ?? 0, 0), {
            symbol: true,
          })}
        </dd>
      </div>
    </dl>
  );
}
