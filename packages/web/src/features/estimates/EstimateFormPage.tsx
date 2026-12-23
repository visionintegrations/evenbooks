import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { useEffect, useRef, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { ChevronDown, FileText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import type { Preferences } from '@/data/types';
import { sds, type EstimateDetail, type EstimateProgress, type SavedEstimate } from '@/data/sales-docs';
import { SALES_DOC_KEYS, sq } from '@/data/sales-docs-queries';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import { useFreshPreferences } from '@/features/settings/use-fresh-preferences';
import { DateField, LineGrid, TotalsBlock } from '@/features/invoices/InvoiceFormPage';
import { newLine, totalsFor, type InvoiceValues } from '@/features/invoices/invoice-schema';
import { canInvoice, canShareLink, estimateStatus, statusChoices } from './estimate-status';
import { defaultEstimate, estimateResolver, fromEstimateDetail, toEstimateInput } from './estimate-schema';
import { ProgressInvoiceDialog } from './ProgressInvoiceDialog';
import { AcceptLinkDialog } from './AcceptLinkDialog';
import { markPendingSend, sentLabel, useSendPrint } from '@/features/send/use-send-print';
import { useWriteLock } from '@/lib/write-lock';

type SaveAction = 'new' | 'close' | 'send';

/** New estimate (spec 3.2). `?customerId=` preselects the customer. */
export function EstimateFormPage() {
  const search = useSearch({ strict: false }) as { customerId?: string };
  // G39: the number and message come from Settings → Sales.
  const { ready, prefs } = useFreshPreferences();
  if (!ready) return <Loading label="Loading estimate…" />;
  return (
    <EstimateForm
      key="new"
      estimateId={null}
      initial={defaultEstimate(new Date(), prefs)}
      prefs={prefs}
      initialCustomerId={search.customerId}
    />
  );
}

/** Edit a saved estimate: `/estimates/$id`. */
export function EstimateEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const estimate = useQuery(sq.estimate(id));
  const progress = useQuery(sq.estimateProgress(id));
  const error = estimate.error ?? progress.error;
  if (error)
    return (
      <LoadError
        className="mt-10"
        error={error}
        onRetry={() => {
          void estimate.refetch();
          void progress.refetch();
        }}
      />
    );
  if (!estimate.data || !progress.data) return <Loading label="Loading estimate…" />;
  return (
    <EstimateForm
      key={id}
      estimateId={id}
      initial={fromEstimateDetail(estimate.data)}
      saved={estimate.data}
      progress={progress.data}
    />
  );
}

function EstimateForm({
  estimateId,
  initial,
  saved,
  progress,
  prefs,
  initialCustomerId,
}: {
  estimateId: string | null;
  initial: InvoiceValues;
  saved?: EstimateDetail;
  progress?: EstimateProgress;
  /** Settings → Sales, for a new estimate's number and message (G39). */
  prefs?: Preferences;
  initialCustomerId?: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useWriteLock();
  const cf = useCustomFieldValues('SaleEstimate', estimateId ?? undefined);
  const sendPrint = useSendPrint('estimate', estimateId, saved?.estimateNo ?? '', true);
  const queryClient = useQueryClient();
  // The newest settings seen (save and new reads them again).
  const latestPrefs = useRef(prefs);
  const { data: customers = [] } = useQuery(q.customers());
  const { data: products = [] } = useQuery(q.products());
  const { data: taxRates = [] } = useQuery(q.taxRates());
  const [memo, setMemo] = useState(saved?.memo ?? '');
  const [acceptedBy, setAcceptedBy] = useState(progress?.acceptedBy ?? '');
  const [acceptedDate, setAcceptedDate] = useState(progress?.acceptedAt ?? '');
  const [serverError, setServerError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'invoice' | 'link' | null>(null);

  const form = useForm<InvoiceValues>({
    resolver: estimateResolver,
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
  // M8-FX slice 3: a foreign customer's estimate shows and sends its exchange rate.
  const fx = useDocumentFx({
    currency: customers.find((c) => c.id === watched.customerId)?.currency,
    date: watched.invoiceDate,
    savedRate: saved?.exchangeRate,
  });
  const [fxShown, setFxShown] = useState(false);
  const status = progress ? estimateStatus(progress) : null;
  const locked = progress?.status === 'converted';

  const pickCustomer = (id: string) => {
    const c = customers.find((x) => x.id === id);
    setValue('customerId', id, { shouldDirty: true, shouldValidate: formState.isSubmitted });
    if (c)
      setValue(
        'billingAddress',
        [c.company && c.company !== c.displayName ? c.company : c.displayName, c.billingAddress]
          .filter(Boolean)
          .join('\n'),
      );
  };

  const [preselected, setPreselected] = useState(false);
  useEffect(() => {
    if (!preselected && initialCustomerId && customers.some((c) => c.id === initialCustomerId)) {
      setPreselected(true);
      pickCustomer(initialCustomerId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, initialCustomerId, preselected]);

  const close = () => {
    if (formState.isDirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/estimates' });
  };

  const refresh = () =>
    Promise.all(SALES_DOC_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const inFlight = useInFlight();
  const save = inFlight((action: SaveAction | 'save') =>
    handleSubmit(async (values) => {
      setServerError(null);
      const cfProblem = cf.check() ?? fx.problem;
      if (cfProblem) {
        if (fx.problem) setFxShown(true);
        setServerError(cfProblem);
        return;
      }
      let result: SavedEstimate;
      try {
        result = await sds().saveEstimate(estimateId, { ...toEstimateInput(values, memo), ...fx.input });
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
      // From here the estimate exists: later failures are warnings, and the form must leave "new" so that
      // saving again updates this estimate instead of creating a duplicate.
      const warnings: string[] = [];
      if (result.memoError) warnings.push(`the memo could not be saved: ${result.memoError}`);
      const cfError = await cf.save(result.id);
      if (cfError) warnings.push(cfError);
      // Accepted by / Accepted date record the customer's acceptance (the engine's "Update status").
      const name = acceptedBy.trim();
      if (name && (name !== (progress?.acceptedBy ?? '') || acceptedDate !== (progress?.acceptedAt ?? ''))) {
        try {
          await sds().updateEstimateStatus(result.id, {
            status: 'accepted',
            acceptedBy: name,
            ...(acceptedDate ? { acceptedDate } : {}),
          });
        } catch (err) {
          warnings.push(`the acceptance could not be recorded: ${errorMessage(err)}`);
        }
      }
      if (warnings.length) {
        await refresh();
        const warning = `Estimate ${result.estimateNo} saved, but ${warnings.join('; ')}`;
        toast(warning, 'error');
        if (estimateId) {
          setServerError(warning);
          reset(values);
        } else void navigate({ to: '/estimates/$id', params: { id: result.id }, replace: true });
        return;
      }
      await refresh();
      toast(`Estimate ${result.estimateNo} saved (${formatMoney(totals.total, { symbol: true })}).`);
      if (action === 'new') {
        if (estimateId) void navigate({ to: '/estimates/new' });
        else {
          // The engine moved the next number on; read it again for the blank form.
          // If that read fails, keep the last settings (default message) but leave the number for the engine.
          const next = await queryClient
            .fetchQuery({ ...q.preferences(), staleTime: 0 })
            .catch(() =>
              latestPrefs.current ? { ...latestPrefs.current, estimateAutoNumber: false } : undefined,
            );
          latestPrefs.current = next;
          reset(defaultEstimate(new Date(), next));
          setMemo('');
          setAcceptedBy('');
          setAcceptedDate('');
        }
      } else if (action === 'close') void navigate({ to: '/estimates' });
      else if (action === 'send' && estimateId) {
        reset(values);
        sendPrint.openSend();
      } else if (action === 'send') {
        markPendingSend('estimate', result.id);
        void navigate({ to: '/estimates/$id', params: { id: result.id }, replace: true });
      } else if (!estimateId)
        void navigate({ to: '/estimates/$id', params: { id: result.id }, replace: true });
      else reset(values);
    })(),
  );

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1);

  const setStatus = async (value: Parameters<typeof statusChoices>[0]) => {
    if (!estimateId || value === 'converted') return;
    try {
      await sds().updateEstimateStatus(estimateId, { status: value });
      await refresh();
      toast(`Estimate marked ${value}.`);
    } catch (err) {
      setServerError(errorMessage(err));
    }
  };

  const linesErrors = formState.errors.lines as { message?: string; root?: { message?: string } } | undefined;
  const linesError = linesErrors?.root?.message ?? linesErrors?.message;
  const asInvoiceForm = form as UseFormReturn<InvoiceValues>;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      onSubmit={(e) => {
        e.preventDefault();
        void save('save');
      }}
      noValidate
      aria-label="Estimate"
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <FileText className="size-5 text-primary" />
        <div>
          <h1 className="text-lg font-semibold leading-tight">
            Estimate{' '}
            <span className="num font-normal text-muted">
              {watched.invoiceNo ? `#${watched.invoiceNo}` : estimateId ? '' : '(new)'}
            </span>
          </h1>
          {status ? (
            <div className="flex items-center gap-2 text-xs">
              <Badge tone={status.tone}>{status.label}</Badge>
              {sendPrint.sent ? (
                <Badge tone="positive" title={`To ${sendPrint.sent.sentTo}`}>
                  {sentLabel(sendPrint.sent.sentAt)}
                </Badge>
              ) : null}
              {!viewOnly && progress && statusChoices(progress.status).length ? (
                <DropdownMenu>
                  <DropdownMenuTrigger className="inline-flex items-center text-primary hover:underline">
                    Update status <ChevronDown className="size-3" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {statusChoices(progress.status).map((c) => (
                      <DropdownMenuItem key={c.value} onSelect={() => void setStatus(c.value)}>
                        {c.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {progress && canShareLink(progress.status) ? (
            <Button size="sm" onClick={() => setDialog('link')}>
              Share acceptance link
            </Button>
          ) : null}
          {progress && canInvoice(progress.status) ? (
            <Button
              size="sm"
              variant="primary"
              disabled={formState.isDirty}
              onClick={() => setDialog('invoice')}
            >
              Create invoice
            </Button>
          ) : null}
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
          {progress && progress.invoices.length ? (
            <div className="mb-4 rounded-md border border-border bg-surface px-4 py-2 text-sm" role="status">
              Invoiced so far{' '}
              <span className="num font-medium">
                {formatMoney(progress.invoicedAmount, { symbol: true })}
              </span>{' '}
              of <span className="num">{formatMoney(progress.total, { symbol: true })}</span> in{' '}
              {progress.invoices.map((i, n) => (
                <span key={i.invoiceId}>
                  {n ? ', ' : ''}
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => void navigate({ to: '/invoices/$id', params: { id: i.invoiceId } })}
                  >
                    invoice {i.invoiceNo}
                  </button>
                </span>
              ))}
              .
            </div>
          ) : null}
          <div className="flex flex-wrap items-start justify-between gap-6">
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
                onChange={pickCustomer}
                invalid={Boolean(formState.errors.customerId)}
              />
              {formState.errors.customerId ? (
                <p className="mt-1 text-xs text-danger">{formState.errors.customerId.message}</p>
              ) : null}
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(totals.total, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[18rem_1fr]">
            <div>
              <Label htmlFor="billing">Billing address</Label>
              <Textarea id="billing" rows={4} {...register('billingAddress')} />
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              <div>
                <Label htmlFor="estimateDate">Estimate date</Label>
                <DateField
                  id="estimateDate"
                  value={watched.invoiceDate ?? ''}
                  invalid={Boolean(formState.errors.invoiceDate)}
                  onChange={(v) => setValue('invoiceDate', v, { shouldDirty: true })}
                />
              </div>
              <div>
                <Label htmlFor="expirationDate">Expiration date</Label>
                <DateField
                  id="expirationDate"
                  value={watched.dueDate ?? ''}
                  invalid={Boolean(formState.errors.dueDate)}
                  onChange={(v) => setValue('dueDate', v, { shouldDirty: true })}
                />
                {formState.errors.dueDate ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.dueDate.message}</p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="acceptedBy">Accepted by</Label>
                <Input id="acceptedBy" value={acceptedBy} onChange={(e) => setAcceptedBy(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="acceptedDate">Accepted date</Label>
                <DateField id="acceptedDate" value={acceptedDate} onChange={setAcceptedDate} />
              </div>
              <div>
                <Label htmlFor="estimateNo">Estimate no.</Label>
                <Input
                  id="estimateNo"
                  className="num"
                  placeholder="Automatic"
                  aria-invalid={Boolean(formState.errors.invoiceNo)}
                  {...register('invoiceNo')}
                />
                {formState.errors.invoiceNo ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.invoiceNo.message}</p>
                ) : null}
              </div>
            </div>
            <CustomFieldsBlock state={cf} />
          </div>

          <ForeignCurrencyFields fx={fx} total={totals.total} showError={fxShown} className="mb-4" />
          {locked ? (
            <p className="mt-4 text-sm text-muted" role="status">
              This estimate is converted, so its lines can no longer change.
            </p>
          ) : null}
          <LineGrid
            form={asInvoiceForm}
            lines={lines}
            products={products}
            cols={{ serviceDate: false, sku: false }}
          />
          {linesError ? <p className="mt-1 text-xs text-danger">{linesError}</p> : null}
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => lines.append([newLine(), newLine(), newLine(), newLine()])}>
              Add lines
            </Button>
            <Button size="sm" onClick={() => lines.replace([newLine(), newLine()])}>
              Clear all lines
            </Button>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_380px]">
            <div className="space-y-4">
              <div>
                <Label htmlFor="msgEstimate">Message displayed on estimate</Label>
                <Textarea id="msgEstimate" rows={3} {...register('messageOnInvoice')} />
              </div>
              <div>
                <Label htmlFor="memo">Memo</Label>
                <Textarea
                  id="memo"
                  rows={2}
                  maxLength={4000}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <TotalsBlock form={asInvoiceForm} totals={totals} taxRates={taxRates} paid={0} />
            </div>
          </div>
        </div>
      </div>

      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <div className="mx-auto">
          <Button
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            onClick={() => {
              if (!estimateId || formState.isDirty)
                toast('Save the estimate first, then print or preview it.', 'info');
              else void sendPrint.printPreview();
            }}
          >
            Print or Preview
          </Button>
          <Button
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            onClick={() =>
              void navigate({
                to: '/settings/forms/$id',
                params: { id: 'default' },
                search: { type: 'SaleEstimate' },
              })
            }
          >
            Customize
          </Button>
        </div>
        <Button variant="footer" type="submit" disabled={formState.isSubmitting}>
          Save
        </Button>
        <div className="flex">
          <Button
            variant="footer-primary"
            className="rounded-r-none"
            onClick={() => void save('close')}
            disabled={formState.isSubmitting}
          >
            Save and close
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
              <DropdownMenuItem onSelect={() => void save('new')}>Save and new</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void save('send')}>Save and send</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {sendPrint.dialog}
      {dialog === 'invoice' && estimateId ? (
        <ProgressInvoiceDialog
          estimateId={estimateId}
          estimateNo={saved?.estimateNo ?? ''}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'link' && estimateId ? (
        <AcceptLinkDialog
          estimateId={estimateId}
          estimateNo={saved?.estimateNo ?? ''}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </form>
  );
}
