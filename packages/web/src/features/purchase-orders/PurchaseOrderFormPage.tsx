import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { PurchaseOrderDetail, PurchaseOrderInput } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import { CategoryGrid, ItemGrid, type StatusColumn } from '@/features/expenses/PurchaseGrids';
import {
  DateField,
  DimensionSelect,
  FieldError,
  FormTitleBar,
  PurchaseFooter,
  usePurchaseRefs,
} from '@/features/expenses/purchase-form';
import {
  lineProblems,
  newCategoryRow,
  newItemRow,
  purchaseTotals,
  sharedClass,
  type CategoryRow,
  type ItemRow,
} from '@/features/expenses/purchase-lines';
import { hasReceipts, poRowsFrom, receivedLabel, toPoLines } from './po-lines';
import { PoStatusBadge } from './PurchaseOrdersPage';

interface Values {
  vendorId: string;
  shipToCustomerId: string;
  shippingAddress: string;
  poDate: string;
  shipVia: string;
  locationId: string;
  headerClassId: string;
  poNumber: string;
  vendorMessage: string;
  memo: string;
  categories: CategoryRow[];
  items: ItemRow[];
}

const blankPo = (): Values => ({
  vendorId: '',
  shipToCustomerId: '',
  shippingAddress: '',
  poDate: todayIso(),
  shipVia: '',
  locationId: '',
  headerClassId: '',
  poNumber: '',
  vendorMessage: '',
  memo: '',
  categories: [newCategoryRow(), newCategoryRow()],
  items: [newItemRow(), newItemRow()],
});

function fromDetail(d: PurchaseOrderDetail, rows: ReturnType<typeof poRowsFrom>): Values {
  return {
    vendorId: d.vendorId,
    shipToCustomerId: d.shipToCustomerId ?? '',
    shippingAddress: d.shippingAddress,
    poDate: d.poDate,
    shipVia: d.shipVia,
    locationId: d.locationId ?? '',
    headerClassId: sharedClass(d.lines),
    poNumber: d.poNumber,
    vendorMessage: d.vendorMessage,
    memo: d.memo,
    categories: rows.categories,
    items: rows.items,
  };
}

/** New purchase order: `/purchase-orders/new` (spec 3.14). */
export function PurchaseOrderFormPage() {
  const { vendorId } = useSearch({ strict: false }) as { vendorId?: string };
  return <PurchaseOrderForm key="new" initial={{ ...blankPo(), vendorId: vendorId ?? '' }} />;
}

/** Edit a saved purchase order: `/purchase-orders/$id`. */
export function PurchaseOrderEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const po = useQuery(q.purchaseOrder(id));
  if (po.isError) return <LoadError className="mt-10" error={po.error} onRetry={() => void po.refetch()} />;
  if (!po.data) return <Loading label="Loading purchase order…" />;
  return <PurchaseOrderForm key={id} saved={po.data} />;
}

function PurchaseOrderForm({ initial, saved }: { initial?: Values; saved?: PurchaseOrderDetail }) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const { dims, categoryOptions, classColumn, billableColumn } = usePurchaseRefs();
  const vendors = useQuery(q.vendors());
  const customers = useQuery(q.customers());
  const products = useQuery(q.purchaseProducts());
  // Rows are built once; later reads of the order (after close / re-open) update the Received column by line id.
  const [savedRows] = useState(() => (saved ? poRowsFrom(saved.lines) : null));
  const [start] = useState<Values>(() =>
    saved && savedRows ? fromDetail(saved, savedRows) : (initial ?? blankPo()),
  );
  const [v, setV] = useState<Values>(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Values>) => setV((cur) => ({ ...cur, ...patch }));
  const poId = saved?.id ?? null;

  const vendor = vendors.data?.find((x) => x.id === v.vendorId);
  const vendorOptions = useMemo(
    () =>
      (vendors.data ?? [])
        .filter((x) => x.active || x.id === v.vendorId)
        .map((x) => ({ value: x.id, label: x.displayName })),
    [vendors.data, v.vendorId],
  );
  const customerOptions = useMemo(
    () => (customers.data ?? []).map((c) => ({ value: c.id, label: c.displayName })),
    [customers.data],
  );
  const totals = purchaseTotals(v.categories, v.items);
  const received = saved ? hasReceipts(saved) : false;

  const status = useMemo<StatusColumn | undefined>(
    () =>
      savedRows
        ? {
            header: 'Received',
            cell: (key) => {
              const id = savedRows.saved[key]?.id;
              const line = saved?.lines.find((l) => l.id === id);
              if (!line) return null;
              const label = receivedLabel(line);
              return label === 'Received' || label === 'Closed' ? (
                <span className="font-medium text-muted">{label}</span>
              ) : (
                <span className="text-muted">{label}</span>
              );
            },
          }
        : undefined,
    [savedRows, saved],
  );

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/purchase-orders' });
  };

  const refresh = () =>
    Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const inFlight = useInFlight();
  const checked = (): PurchaseOrderInput | null => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!v.vendorId) errs.vendorId = 'Choose a vendor';
    if (!v.poDate) errs.poDate = 'Enter the purchase order date';
    const problems = lineProblems(v.categories, v.items, undefined, { noNegatives: true });
    if (problems.length) errs.lines = problems.map((p) => p.message).join('. ');
    setErrors(errs);
    if (Object.keys(errs).length) return null;
    const perTransaction = Boolean(dims.data?.classes.enabled && dims.data.classes.perTransaction);
    return {
      vendorId: v.vendorId,
      poDate: v.poDate,
      poNumber: v.poNumber,
      shipToCustomerId: v.shipToCustomerId || null,
      shippingAddress: v.shippingAddress,
      shipVia: v.shipVia,
      vendorMessage: v.vendorMessage,
      memo: v.memo,
      locationId: dims.data?.locations.enabled ? v.locationId || null : null,
      lines: toPoLines(v.categories, v.items, savedRows?.saved ?? {}, {
        headerClassId: v.headerClassId,
        perTransaction,
        billable: Boolean(billableColumn),
      }),
    };
  };

  const save = inFlight(async (action: 'new' | 'close') => {
    const input = checked();
    if (!input) return;
    setBusy(true);
    try {
      const r = await ds().savePurchaseOrder(poId, input);
      await refresh();
      toast(
        `Purchase order ${r.poNumber} of ${formatMoney(totals.total, { symbol: true })} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'close') close();
      else if (poId) void navigate({ to: '/purchase-orders/new' });
      else setV(blankPo());
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  const setClosed = inFlight(async (closed: boolean) => {
    if (!poId) return;
    setBusy(true);
    setServerError(null);
    try {
      await (closed ? ds().closePurchaseOrder(poId) : ds().reopenPurchaseOrder(poId));
      await refresh();
      toast(`Purchase order ${saved?.poNumber ?? ''} ${closed ? 'closed' : 're-opened'}.`);
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  const remove = inFlight(async () => {
    if (!poId || !window.confirm('Delete this purchase order?')) return;
    setBusy(true);
    setServerError(null);
    try {
      await ds().deletePurchaseOrder(poId);
      await refresh();
      toast(`Purchase order ${saved?.poNumber ?? ''} deleted.`);
      void navigate({ to: '/purchase-orders' });
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  const loadError = dims.error ?? vendors.error ?? customers.error ?? products.error;
  if (loadError)
    return (
      <LoadError
        className="mt-10"
        error={loadError}
        onRetry={() => {
          void dims.refetch();
          void vendors.refetch();
          void customers.refetch();
          void products.refetch();
        }}
      />
    );
  if (!dims.data || !vendors.data || !customers.data || !products.data) return <Loading label="Loading…" />;
  const d = dims.data;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Purchase order"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <FormTitleBar
        icon={ClipboardList}
        title={saved ? `Purchase order #${saved.poNumber}` : 'Purchase order'}
        sample={sample}
        onClose={close}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="po-vendor">Vendor</Label>
                <Combobox
                  id="po-vendor"
                  ariaLabel="Vendor"
                  placeholder="Choose a vendor"
                  options={vendorOptions}
                  value={v.vendorId}
                  onChange={(vendorId) => set({ vendorId })}
                  invalid={Boolean(errors.vendorId)}
                />
                <FieldError>{errors.vendorId}</FieldError>
              </div>
              <div className="w-64">
                <Label htmlFor="po-email">Email</Label>
                <Input id="po-email" readOnly value={vendor?.email ?? ''} />
              </div>
              <div>
                <p className="text-xs font-medium text-muted">Purchase Order status</p>
                <p className="mt-2" aria-label="Purchase Order status">
                  <PoStatusBadge status={saved?.status ?? 'open'} />
                </p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(totals.total, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <Label htmlFor="po-address">Mailing address</Label>
              <Textarea id="po-address" rows={3} readOnly value={vendor?.mailingAddress ?? ''} />
            </div>
            <div>
              <Label htmlFor="po-ship-to">Ship to</Label>
              <Combobox
                id="po-ship-to"
                ariaLabel="Ship to"
                placeholder="Choose a customer (optional)"
                options={customerOptions}
                value={v.shipToCustomerId}
                onChange={(shipToCustomerId) => {
                  const c = customers.data?.find((x) => x.id === shipToCustomerId);
                  // Choosing a customer fills a blank shipping address with theirs.
                  set({
                    shipToCustomerId,
                    ...(c && !v.shippingAddress.trim() ? { shippingAddress: c.billingAddress } : {}),
                  });
                }}
              />
            </div>
            <div>
              <Label htmlFor="po-shipping-address">Shipping address</Label>
              <Textarea
                id="po-shipping-address"
                rows={3}
                value={v.shippingAddress}
                onChange={(e) => set({ shippingAddress: e.target.value })}
              />
            </div>
            <div className="space-y-3">
              <div>
                <Label htmlFor="po-date">Purchase Order date</Label>
                <DateField
                  id="po-date"
                  value={v.poDate}
                  invalid={Boolean(errors.poDate)}
                  onChange={(poDate) => set({ poDate })}
                />
                <FieldError>{errors.poDate}</FieldError>
              </div>
              <div>
                <Label htmlFor="po-ship-via">Ship via</Label>
                <Input
                  id="po-ship-via"
                  value={v.shipVia}
                  onChange={(e) => set({ shipVia: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
            {d.classes.enabled && d.classes.perTransaction ? (
              <DimensionSelect
                id="po-class"
                label="Class"
                options={d.classes.options}
                value={v.headerClassId}
                onChange={(headerClassId) => set({ headerClassId })}
              />
            ) : null}
            {d.locations.enabled ? (
              <DimensionSelect
                id="po-location"
                label={d.locations.label}
                options={d.locations.options}
                value={v.locationId}
                onChange={(locationId) => set({ locationId })}
              />
            ) : null}
            <div>
              <Label htmlFor="po-no">Purchase Order no.</Label>
              <Input
                id="po-no"
                value={v.poNumber}
                placeholder="Automatic"
                aria-invalid={Boolean(errors.poNumber)}
                onChange={(e) => set({ poNumber: e.target.value })}
              />
              <FieldError>{errors.poNumber}</FieldError>
            </div>
          </div>

          <CategoryGrid
            rows={v.categories}
            onChange={(categories) => set({ categories })}
            accounts={categoryOptions}
            classes={classColumn}
            customers={billableColumn}
            status={status}
          />
          <ItemGrid
            rows={v.items}
            onChange={(items) => set({ items })}
            products={products.data}
            classes={classColumn}
            customers={billableColumn}
            status={status}
          />
          <FieldError>{errors.lines}</FieldError>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_1fr_340px]">
            <div>
              <Label htmlFor="po-message">Your message to vendor</Label>
              <Textarea
                id="po-message"
                rows={3}
                value={v.vendorMessage}
                onChange={(e) => set({ vendorMessage: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="po-memo">Memo</Label>
              <Textarea
                id="po-memo"
                rows={3}
                value={v.memo}
                onChange={(e) => set({ memo: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
                <div className="flex justify-between py-1.5 font-semibold">
                  <dt>Total</dt>
                  <dd className="num">{formatMoney(totals.total, { symbol: true })}</dd>
                </div>
              </dl>
              {saved?.linkedDocuments.length ? (
                <section aria-label="Linked transactions" className="text-sm">
                  <h3 className="mb-1 font-semibold">Linked transactions</h3>
                  <ul className="space-y-1">
                    {saved.linkedDocuments.map((doc) => (
                      <li
                        key={`${doc.documentType}:${doc.documentId}`}
                        className="flex justify-between gap-2"
                      >
                        {doc.documentType === 'bill' ? (
                          <Link
                            to="/bills/$id"
                            params={{ id: doc.documentId }}
                            className="text-primary hover:underline"
                          >
                            Bill {doc.documentNumber}
                          </Link>
                        ) : (
                          <Link
                            to="/expenses/$id"
                            params={{ id: doc.documentId }}
                            className="text-primary hover:underline"
                          >
                            Expense {doc.documentNumber}
                          </Link>
                        )}
                        <span className="text-muted">{doc.date ? formatDate(doc.date) : ''}</span>
                        <span className="num">{formatMoney(doc.receivedAmount, { symbol: true })}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      <PurchaseFooter
        editing={Boolean(poId)}
        saving={busy}
        onCancel={close}
        onClear={() => {
          setV(poId ? start : blankPo());
          setErrors({});
          setServerError(null);
        }}
        onSaveNew={() => void save('new')}
        extra={
          saved ? (
            <>
              <Button
                variant="footer"
                disabled={busy}
                onClick={() => void setClosed(saved.status === 'open')}
              >
                {saved.status === 'open' ? 'Close purchase order' : 'Re-open purchase order'}
              </Button>
              <Button
                variant="footer"
                disabled={busy || received}
                title={
                  received ? 'Part of this order is on a bill or expense, so it can’t be deleted.' : undefined
                }
                onClick={() => void remove()}
              >
                Delete
              </Button>
            </>
          ) : null
        }
      />
    </form>
  );
}
