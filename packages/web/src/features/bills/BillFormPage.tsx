import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { useMemo, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { BillDetail, BillInput } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { useWriteLock } from '@/lib/write-lock';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { BUILTIN_TERMS, dueDateForTerm } from '@/lib/terms';
import { CategoryGrid, ItemGrid } from '@/features/expenses/PurchaseGrids';
import { BillApprovalPanel } from '@/features/bill-approvals/BillApprovalPanel';
import { useApprovalSettings } from '@/features/bill-approvals/hooks';
import { needsApproval, primaryLabel } from '@/features/bill-approvals/model';
import { saveBillWithApproval } from '@/features/bill-approvals/save';
import { AttachmentsBox } from '@/features/attachments/AttachmentsBox';
import { useFormAttachments } from '@/features/attachments/use-form-attachments';
import {
  DateField,
  DimensionSelect,
  FieldError,
  FormTitleBar,
  PurchaseFooter,
  usePurchaseRefs,
} from '@/features/expenses/purchase-form';
import {
  categoryRowsFrom,
  itemRowsFrom,
  lineProblems,
  newCategoryRow,
  newItemRow,
  purchaseTotals,
  sharedClass,
  toCategoryLines,
  toItemLines,
  type CategoryRow,
  type ItemRow,
} from '@/features/expenses/purchase-lines';
import { useInFlight } from '@/lib/use-in-flight';
import { MakeRecurringButton } from '@/features/recurring/MakeRecurring';
import {
  LinkedPurchaseOrdersNote,
  PickedPoRows,
  ReceivePurchaseOrders,
} from '@/features/purchase-orders/AddPurchaseOrdersDrawer';
import {
  pickedProblems,
  pickedTotal,
  toReceipts,
  type PickedPoLine,
} from '@/features/purchase-orders/po-lines';

interface Values {
  vendorId: string;
  /** Built-in term id: a due-date helper only (the engine's bill has no terms column). */
  termId: string;
  billDate: string;
  dueDate: string;
  billNo: string;
  memo: string;
  locationId: string;
  headerClassId: string;
  categories: CategoryRow[];
  items: ItemRow[];
}

const NET_30 = BUILTIN_TERMS.find((t) => t.id === 'net_30')!;

const blankBill = (now = new Date()): Values => {
  const today = todayIso(now);
  return {
    vendorId: '',
    termId: NET_30.id,
    billDate: today,
    dueDate: dueDateForTerm(today, NET_30),
    billNo: '',
    memo: '',
    locationId: '',
    headerClassId: '',
    categories: [newCategoryRow(), newCategoryRow()],
    items: [newItemRow(), newItemRow()],
  };
};

const fromDetail = (d: BillDetail): Values => ({
  vendorId: d.vendorId,
  termId: '',
  billDate: d.billDate,
  dueDate: d.dueDate,
  billNo: d.billNo,
  memo: d.memo,
  locationId: d.locationId ?? '',
  headerClassId: sharedClass([...d.categoryLines, ...d.itemLines]),
  categories: categoryRowsFrom(d.categoryLines),
  items: itemRowsFrom(d.itemLines),
});

/** New bill: `/bills/new` (spec 3.11). */
export function BillFormPage() {
  const { vendorId } = useSearch({ strict: false }) as { vendorId?: string };
  return <BillForm key="new" billId={null} initial={{ ...blankBill(), vendorId: vendorId ?? '' }} />;
}

/** Edit a saved bill: `/bills/$id`. */
export function BillEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const bill = useQuery(q.bill(id));
  if (bill.isError)
    return <LoadError className="mt-10" error={bill.error} onRetry={() => void bill.refetch()} />;
  if (!bill.data) return <Loading label="Loading bill…" />;
  return <BillForm key={id} billId={id} initial={fromDetail(bill.data)} saved={bill.data} />;
}

function BillForm({
  billId,
  initial,
  saved,
}: {
  billId: string | null;
  initial: Values;
  saved?: BillDetail;
}) {
  const locked = useWriteLock();
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const cf = useCustomFieldValues('Bill', billId ?? undefined);
  const files = useFormAttachments('Bill', billId, saved?.attachments);
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const { accounts, dims, categoryOptions, classColumn, billableColumn } = usePurchaseRefs();
  const vendors = useQuery(q.vendors());
  const products = useQuery(q.purchaseProducts());
  const [v, setV] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** M7-3c: purchase order lines to receive on this bill. */
  const [poLines, setPoLines] = useState<PickedPoLine[]>([]);
  const set = (patch: Partial<Values>) => setV((cur) => ({ ...cur, ...patch }));

  const vendor = vendors.data?.find((x) => x.id === v.vendorId);
  const vendorOptions = useMemo(
    () =>
      (vendors.data ?? [])
        .filter((x) => x.active || x.id === v.vendorId)
        .map((x) => ({
          value: x.id,
          label: x.displayName,
          sub: x.company !== x.displayName ? x.company : undefined,
        })),
    [vendors.data, v.vendorId],
  );
  const gridTotals = purchaseTotals(v.categories, v.items);
  const poCents = pickedTotal(poLines);
  const totals = { ...gridTotals, total: gridTotals.total + poCents };
  // M8-FX slice 3: a foreign vendor's bill shows and sends its exchange rate.
  const fx = useDocumentFx({ currency: vendor?.currency, date: v.billDate, savedRate: saved?.exchangeRate });
  const [fxShown, setFxShown] = useState(false);
  const paid = saved?.paid ?? 0;
  const approvalSettings = useApprovalSettings();
  const approval = needsApproval(approvalSettings.data, totals.total, Boolean(saved?.open));

  const close = () => {
    // Back to where the form was opened from; straight to the list when it was opened directly.
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/bills' });
  };

  const onTerms = (termId: string) => {
    const term = BUILTIN_TERMS.find((t) => t.id === termId);
    set({ termId, ...(term ? { dueDate: dueDateForTerm(v.billDate, term) } : {}) });
  };
  const onBillDate = (billDate: string) => {
    const term = BUILTIN_TERMS.find((t) => t.id === v.termId);
    set({ billDate, ...(term ? { dueDate: dueDateForTerm(billDate, term) } : {}) });
  };

  const addVendor = async (name: string) => {
    if (!name.trim()) return;
    try {
      const created = await ds().quickAddVendor(name);
      await queryClient.invalidateQueries({ queryKey: ['vendors'] });
      set({ vendorId: created.id });
    } catch (err) {
      setServerError(errorMessage(err));
    }
  };

  const inFlight = useInFlight();
  /** Checks the form and returns the bill to save, or null (errors shown). Recurring bills are numbered by the engine. */
  const checkedBill = (requireBillNo: boolean, withPoLines = true): BillInput | null => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!v.vendorId) errs.vendorId = 'Choose a vendor';
    if (!v.billDate) errs.billDate = 'Enter the bill date';
    if (!v.dueDate) errs.dueDate = 'Enter the due date';
    else if (v.billDate && v.dueDate < v.billDate) errs.dueDate = 'Due date is before the bill date';
    // The engine checks bill numbers across all vendors and can't save a blank one twice.
    if (requireBillNo && !v.billNo.trim()) errs.billNo = 'Enter the bill no.';
    const po = withPoLines ? poLines : [];
    const problems = [
      ...lineProblems(
        v.categories,
        v.items,
        { lines: po.length, cents: pickedTotal(po) },
        {
          allowZeroTotal: true,
          inventory: (id) => Boolean(products.data?.some((p) => p.id === id && p.inventory)),
        },
      ).map((p) => p.message),
      ...pickedProblems(po),
    ];
    if (problems.length) errs.lines = problems.join('. ');
    setErrors(errs);
    if (Object.keys(errs).length) return null;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return null;
    }
    const perTransaction = Boolean(dims.data?.classes.enabled && dims.data.classes.perTransaction);
    const tags = { headerClassId: v.headerClassId, perTransaction, billable: Boolean(billableColumn) };
    return {
      vendorId: v.vendorId,
      billDate: v.billDate,
      dueDate: v.dueDate,
      billNo: v.billNo,
      memo: v.memo,
      locationId: dims.data?.locations.enabled ? v.locationId || null : null,
      categoryLines: toCategoryLines(
        v.categories,
        tags,
        (id) => accounts.data?.find((a) => a.id === id)?.name ?? '',
      ),
      itemLines: toItemLines(v.items, tags),
      ...(po.length ? { purchaseOrderLines: toReceipts(po) } : {}),
      ...fx.input,
    };
  };

  const save = inFlight(async (action: 'new' | 'close') => {
    const input = checkedBill(true);
    if (!input) return;
    const cfProblem = cf.check();
    if (cfProblem) {
      setServerError(cfProblem);
      return;
    }
    setServerError(null);
    setSaving(true);
    try {
      // Bill approvals: a bill that needs approval is saved as a draft (posts nothing) and submitted. The engine
      // has the last word (base-currency total): BILL_APPROVAL_REQUIRED falls back to save-and-submit.
      const r = await saveBillWithApproval(billId, { ...input, attachments: files.keys() }, approval);
      await files.afterSave(r.id);
      const cfError = await cf.save(r.id);
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      // The picked PO lines are on the saved document now.
      setPoLines([]);
      const amount = formatMoney(totals.total, { symbol: true });
      const savedText = r.submitError
        ? `Bill ${r.billNo} of ${amount} saved as a draft, but it was not submitted for approval: ${r.submitError} Submit it from the bill.`
        : r.submitted
          ? `Bill ${r.billNo} of ${amount} saved and submitted for approval.`
          : `Bill ${r.billNo} of ${amount} saved.`;
      if (cfError || r.submitError) {
        // The bill is saved; stay on it so a retry edits it instead of creating a duplicate (the custom fields
        // block keeps the values and offers a retry; the approval panel offers Submit).
        toast(cfError ? `${savedText} ${cfError}` : savedText, 'error');
        if (r.submitError) setServerError(savedText);
        if (!billId) void navigate({ to: '/bills/$id', params: { id: r.id }, replace: true });
        return;
      }
      toast(`${savedText}${!r.submitted && sample ? ' Sample data: nothing was sent to the server.' : ''}`);
      if (action === 'close') close();
      else if (billId) void navigate({ to: '/bills/new' });
      else {
        setV(blankBill());
        files.reset([]);
      }
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  const loadError = accounts.error ?? dims.error ?? vendors.error ?? products.error;
  if (loadError)
    return (
      <LoadError
        className="mt-10"
        error={loadError}
        onRetry={() => {
          void accounts.refetch();
          void dims.refetch();
          void vendors.refetch();
          void products.refetch();
        }}
      />
    );
  if (!accounts.data || !dims.data || !vendors.data || !products.data) return <Loading label="Loading…" />;
  const d = dims.data;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Bill"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <FormTitleBar
        icon={FileText}
        title={saved ? `Bill ${saved.billNo ? `#${saved.billNo}` : ''}`.trim() : 'Bill'}
        sample={sample}
        onClose={close}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          {billId ? <LinkedPurchaseOrdersNote documentType="bill" id={billId} /> : null}
          <ReceivePurchaseOrders
            vendorId={v.vendorId}
            title="Add to bill"
            picked={poLines}
            onChange={setPoLines}
          />
          {billId ? <BillApprovalPanel billId={billId} /> : null}
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="bill-vendor">Vendor</Label>
                <Combobox
                  id="bill-vendor"
                  ariaLabel="Vendor"
                  placeholder="Choose a vendor"
                  options={vendorOptions}
                  value={v.vendorId}
                  onChange={(vendorId) => {
                    set({ vendorId });
                    if (vendorId !== v.vendorId) setPoLines([]);
                  }}
                  onAddNew={(text) => void addVendor(text)}
                  invalid={Boolean(errors.vendorId)}
                />
                <FieldError>{errors.vendorId}</FieldError>
              </div>
              <div className="w-64">
                <Label htmlFor="bill-address">Mailing address</Label>
                <Textarea id="bill-address" rows={3} readOnly value={vendor?.mailingAddress ?? ''} />
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Balance due</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(totals.total - paid, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-5">
            <div>
              <Label htmlFor="bill-terms">Terms</Label>
              <Select id="bill-terms" value={v.termId} onChange={(e) => onTerms(e.target.value)}>
                <option value="">—</option>
                {BUILTIN_TERMS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="bill-date">Bill date</Label>
              <DateField
                id="bill-date"
                value={v.billDate}
                invalid={Boolean(errors.billDate)}
                onChange={onBillDate}
              />
              <FieldError>{errors.billDate}</FieldError>
            </div>
            <div>
              <Label htmlFor="bill-due">Due date</Label>
              <DateField
                id="bill-due"
                value={v.dueDate}
                invalid={Boolean(errors.dueDate)}
                onChange={(dueDate) => set({ dueDate })}
              />
              <FieldError>{errors.dueDate}</FieldError>
            </div>
            <div>
              <Label htmlFor="bill-no">Bill no.</Label>
              <Input
                id="bill-no"
                value={v.billNo}
                aria-invalid={Boolean(errors.billNo)}
                onChange={(e) => set({ billNo: e.target.value })}
              />
              <FieldError>{errors.billNo}</FieldError>
            </div>
            {d.locations.enabled ? (
              <DimensionSelect
                id="bill-location"
                label={d.locations.label}
                options={d.locations.options}
                value={v.locationId}
                onChange={(locationId) => set({ locationId })}
              />
            ) : null}
            {d.classes.enabled && d.classes.perTransaction ? (
              <DimensionSelect
                id="bill-class"
                label="Class"
                options={d.classes.options}
                value={v.headerClassId}
                onChange={(headerClassId) => set({ headerClassId })}
              />
            ) : null}
          </div>
          <CustomFieldsBlock state={cf} />
          <ForeignCurrencyFields fx={fx} total={totals.total} showError={fxShown} className="mb-4" />

          <CategoryGrid
            rows={v.categories}
            onChange={(categories) => set({ categories })}
            accounts={categoryOptions}
            classes={classColumn}
            customers={billableColumn}
          />
          <ItemGrid
            rows={v.items}
            onChange={(items) => set({ items })}
            products={products.data}
            classes={classColumn}
            customers={billableColumn}
          />
          <PickedPoRows
            picked={poLines}
            onRemove={(id) => setPoLines(poLines.filter((p) => p.line.id !== id))}
          />
          <FieldError>{errors.lines}</FieldError>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="bill-memo">Memo</Label>
              <Textarea
                id="bill-memo"
                rows={3}
                value={v.memo}
                onChange={(e) => set({ memo: e.target.value })}
              />
              <AttachmentsBox className="mt-4" files={files.files} onChange={files.setFiles} />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
                <div className="flex justify-between py-1.5 font-semibold">
                  <dt>Total</dt>
                  <dd className="num">{formatMoney(totals.total, { symbol: true })}</dd>
                </div>
                {paid > 0 ? (
                  <div className="flex justify-between py-1.5">
                    <dt>Paid</dt>
                    <dd className="num">{formatMoney(paid, { symbol: true })}</dd>
                  </div>
                ) : null}
              </dl>
            </div>
          </div>
        </div>
      </div>
      <PurchaseFooter
        editing={Boolean(billId)}
        saving={saving}
        onCancel={close}
        onClear={() => {
          setV(billId ? initial : blankBill());
          files.reset(billId ? undefined : []);
          setPoLines([]);
          setErrors({});
          setServerError(null);
        }}
        onSaveNew={() => void save('new')}
        primaryLabel={primaryLabel(approval, saving)}
        extra={
          <>
            <MakeRecurringButton
              txnLabel="Bill"
              defaultName={vendor ? `${vendor.displayName} bill` : ''}
              buildSource={() => {
                // A recurring template never receives purchase order lines.
                const input = checkedBill(false, false);
                return input ? { txnType: 'bill', input } : null;
              }}
            />
            {saved && saved.balance > 0 && !locked ? (
              <Link
                to="/pay-bills"
                search={{ billId: saved.id }}
                className="ml-4 text-sm font-medium text-footer-bar-fg underline-offset-2 hover:underline"
              >
                Make payment
              </Link>
            ) : null}
          </>
        }
      />
    </form>
  );
}
