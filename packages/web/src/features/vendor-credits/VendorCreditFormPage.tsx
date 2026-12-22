/**
 * P4d vendor credit (design/p4-credits-paid-at-sale.md, "Web"): Vendor, Mailing address, Date, Ref no., Location,
 * the Category details and Item details grids, Memo, and "Credit amount" top-right. A new credit posts at once (D8,
 * never a draft). A saved one opens read-only; More offers Apply to bills, Record a refund and Void. Its "Applied to"
 * history lists bills (Remove) and refunds (Void): the engine refuses to void the credit until those are gone.
 */
import { ForeignCurrencyFields, useDocumentFx } from '@/components/ForeignCurrencyFields';
import { useMemo, useRef, useState } from 'react';
import { useParams, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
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
import { q } from '@/data/queries';
import { newIdempotencyKey } from '@/data/sales-forms';
import type { Account, BillSummary, PurchaseProduct } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { vcq, vcs, VENDOR_CREDIT_KEYS, type VendorCredit } from '@/data/vendor-credits';
import { CategoryGrid, ItemGrid } from '@/features/expenses/PurchaseGrids';
import { DateField, DimensionSelect, FieldError, usePurchaseRefs } from '@/features/expenses/purchase-form';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  NewFooter,
  ReadField,
  useClose,
} from '@/features/money/MoneyFormShell';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney, parseMoney, type Cents } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useInFlight } from '@/lib/use-in-flight';
import {
  applicationProblems,
  blankVendorCredit,
  defaultApplication,
  refundAccounts,
  refundInput,
  toVendorCreditInput,
  vendorCreditAbilities,
  vendorCreditProblems,
  vendorCreditTotal,
  type RefundDraft,
  type VendorCreditValues,
} from './vendor-credit-logic';

const ICON = <FileMinus className="size-5 text-primary" />;
const money = (c: number) => formatMoney(c, { symbol: true });
const VOID_EFFECT =
  'What it took off your payables and the expense or inventory accounts is put back on the credit date.';

export function VendorCreditNewPage() {
  const { vendorId } = useSearch({ strict: false }) as { vendorId?: string };
  return <NewVendorCredit key="new" vendorId={vendorId ?? ''} />;
}

export function VendorCreditViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const credit = useQuery(vcq.one(id));
  if (credit.isError) return <LoadError error={credit.error} onRetry={() => void credit.refetch()} />;
  if (!credit.data) return <Loading label="Loading vendor credit…" />;
  return <SavedVendorCredit key={id} credit={credit.data} />;
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => Promise.all(VENDOR_CREDIT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

// --- New ---------------------------------------------------------------------------------------------------------

function NewVendorCredit({ vendorId }: { vendorId: string }) {
  const sample = useIsSampleData();
  const toast = useToast();
  const close = useClose('/vendors');
  const can = useCan();
  const abilities = vendorCreditAbilities(can);
  const invalidate = useInvalidate();
  const { accounts, dims, categoryOptions, classColumn } = usePurchaseRefs();
  const vendors = useQuery(q.vendors());
  const products = useQuery(q.purchaseProducts());
  const [v, setV] = useState<VendorCreditValues>(() => blankVendorCredit(vendorId));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const afterSave = useRef<'new' | 'close'>('close');
  const inFlight = useInFlight();
  const set = (patch: Partial<VendorCreditValues>) => setV((cur) => ({ ...cur, ...patch }));
  const vendor = vendors.data?.find((x) => x.id === v.vendorId);
  // M8-FX slice 3: a foreign vendor's credit shows and sends its exchange rate.
  const fx = useDocumentFx({ currency: vendor?.currency, date: v.date });
  const [fxShown, setFxShown] = useState(false);
  const vendorOptions = useMemo(
    () =>
      (vendors.data ?? [])
        .filter((x) => x.active || x.id === v.vendorId)
        .map((x) => ({ value: x.id, label: x.displayName })),
    [vendors.data, v.vendorId],
  );

  const save = inFlight(async () => {
    setServerError(null);
    const errs = vendorCreditProblems(v, (id) =>
      Boolean(products.data?.some((p) => p.id === id && p.inventory)),
    );
    setErrors(errs);
    if (Object.keys(errs).length || !dims.data) return;
    if (fx.problem) {
      setFxShown(true);
      setServerError(fx.problem);
      return;
    }
    setSaving(true);
    // One key per Save click: a retry of this click cannot post twice.
    const key = newIdempotencyKey();
    try {
      const input = toVendorCreditInput(v, {
        perTransactionClass: Boolean(dims.data.classes.enabled && dims.data.classes.perTransaction),
        locationsOn: dims.data.locations.enabled,
        accountName: (id) => accounts.data?.find((a) => a.id === id)?.name ?? '',
      });
      const r = await vcs().createVendorCredit({ ...input, ...fx.input }, key);
      await invalidate();
      toast(
        `Vendor credit${r.number ? ` ${r.number}` : ''} of ${money(vendorCreditTotal(v))} saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (afterSave.current === 'new') setV(blankVendorCredit());
      else close();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });
  const submit = (mode: 'new' | 'close') => {
    afterSave.current = mode;
    void save();
  };

  const loadError = accounts.error ?? dims.error ?? vendors.error ?? products.error;
  if (loadError) return <LoadError error={loadError} onRetry={() => void vendors.refetch()} />;
  if (!accounts.data || !dims.data || !vendors.data || !products.data) return <Loading label="Loading…" />;
  const d = dims.data;

  return (
    <MoneyFormShell
      title="Vendor credit"
      icon={ICON}
      sample={sample}
      onClose={close}
      onSubmit={() => submit('close')}
      footer={
        <NewFooter
          onCancel={close}
          onClear={() => {
            setV(blankVendorCredit(v.vendorId));
            setErrors({});
            setServerError(null);
          }}
          onSaveNew={() => submit('new')}
          saving={saving || !abilities.create}
        />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex flex-wrap gap-4">
          <div className="w-72">
            <Label htmlFor="vc-vendor">Vendor</Label>
            <Combobox
              id="vc-vendor"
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
            <Label htmlFor="vc-address">Mailing address</Label>
            <Textarea id="vc-address" rows={3} readOnly value={vendor?.mailingAddress ?? ''} />
          </div>
        </div>
        <BigAmount label="Credit amount">{money(vendorCreditTotal(v))}</BigAmount>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
        <div>
          <Label htmlFor="vc-date">Date</Label>
          <DateField
            id="vc-date"
            value={v.date}
            invalid={Boolean(errors.date)}
            onChange={(date) => set({ date })}
          />
          <FieldError>{errors.date}</FieldError>
        </div>
        <div>
          <Label htmlFor="vc-ref">Ref no.</Label>
          <Input
            id="vc-ref"
            maxLength={255}
            value={v.refNo}
            onChange={(e) => set({ refNo: e.target.value })}
          />
        </div>
        {d.locations.enabled ? (
          <DimensionSelect
            id="vc-location"
            label={d.locations.label}
            options={d.locations.options}
            value={v.locationId}
            onChange={(locationId) => set({ locationId })}
          />
        ) : null}
        {d.classes.enabled && d.classes.perTransaction ? (
          <DimensionSelect
            id="vc-class"
            label="Class"
            options={d.classes.options}
            value={v.headerClassId}
            onChange={(headerClassId) => set({ headerClassId })}
          />
        ) : null}
      </div>

      <ForeignCurrencyFields fx={fx} total={vendorCreditTotal(v)} showError={fxShown} className="mt-4" />
      <CategoryGrid
        rows={v.categories}
        onChange={(categories) => set({ categories })}
        accounts={categoryOptions}
        classes={classColumn}
      />
      <ItemGrid
        rows={v.items}
        onChange={(items) => set({ items })}
        products={products.data}
        classes={classColumn}
      />
      <FieldError>{errors.lines}</FieldError>

      <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
        <div>
          <Label htmlFor="vc-memo">Memo</Label>
          <Textarea id="vc-memo" rows={3} value={v.memo} onChange={(e) => set({ memo: e.target.value })} />
        </div>
        <div className="space-y-2">
          <FormAlert>{serverError}</FormAlert>
          <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
            <div className="flex justify-between py-1.5 font-semibold">
              <dt>Total</dt>
              <dd className="num">{money(vendorCreditTotal(v))}</dd>
            </div>
          </dl>
        </div>
      </div>
    </MoneyFormShell>
  );
}

// --- Saved -------------------------------------------------------------------------------------------------------

function SavedVendorCredit({ credit }: { credit: VendorCredit }) {
  const sample = useIsSampleData();
  const toast = useToast();
  const close = useClose('/vendors');
  const can = useCan();
  const abilities = vendorCreditAbilities(can);
  const invalidate = useInvalidate();
  const accounts = useQuery(q.accounts());
  const deposit = useQuery(q.depositAccounts());
  const products = useQuery(q.purchaseProducts());
  const vendors = useQuery(q.vendors());
  const dims = useQuery(q.dimensions());
  const applications = useQuery(vcq.applications(credit.id));
  const refunds = useQuery(vcq.refunds(credit.id));
  const [dialog, setDialog] = useState<'apply' | 'refund' | 'void' | null>(null);
  const [voidRefundId, setVoidRefundId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyRef = useRef<HTMLElement>(null);
  const live = !credit.voided;
  const vendor = vendors.data?.find((x) => x.id === credit.vendorId);
  const fx = useDocumentFx({ currency: vendor?.currency, date: credit.date, savedRate: credit.exchangeRate });
  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.name ?? '';

  const removeApplication = async (id: string) => {
    setHistoryError(null);
    try {
      await vcs().removeApplication(id);
      await invalidate();
      toast('The credit is no longer applied to that bill.');
    } catch (err) {
      setHistoryError(errorMessage(err));
    }
  };

  const showHistory = () => {
    setDialog(null);
    historyRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    historyRef.current?.focus();
  };

  return (
    <MoneyFormShell
      title={`Vendor credit ${credit.refNo || credit.number}`.trim()}
      icon={ICON}
      sample={sample}
      voided={credit.voided}
      onClose={close}
      footer={
        <>
          <Button variant="footer" onClick={close}>
            Close
          </Button>
          {live && (abilities.apply || abilities.refund || abilities.void) ? (
            <div className="ml-auto">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="footer">
                    More <ChevronDown className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {abilities.apply ? (
                    <DropdownMenuItem disabled={credit.remaining <= 0} onSelect={() => setDialog('apply')}>
                      Apply to bills
                    </DropdownMenuItem>
                  ) : null}
                  {abilities.refund ? (
                    <DropdownMenuItem disabled={credit.remaining <= 0} onSelect={() => setDialog('refund')}>
                      Record a refund
                    </DropdownMenuItem>
                  ) : null}
                  {abilities.void ? (
                    <DropdownMenuItem onSelect={() => setDialog('void')}>Void</DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null}
        </>
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-3">
          <ReadField label="Vendor">{credit.vendorName || vendor?.displayName}</ReadField>
          <ReadField label="Mailing address">
            <span className="whitespace-pre-line">{vendor?.mailingAddress}</span>
          </ReadField>
          <ReadField label="Date">{formatDate(credit.date)}</ReadField>
          <ReadField label="Ref no.">{credit.refNo}</ReadField>
          {dims.data?.locations.enabled ? (
            <ReadField label={dims.data.locations.label}>
              {dims.data.locations.options.find((o) => o.id === credit.locationId)?.name}
            </ReadField>
          ) : null}
        </div>
        <div className="space-y-2">
          <BigAmount label="Credit amount">{money(credit.total)}</BigAmount>
          <p className="text-right text-sm text-muted">
            Credit left <span className="num">{money(credit.remaining)}</span>
          </p>
        </div>
      </div>

      <p className="mt-4 rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">
        {credit.voided
          ? 'This vendor credit is voided.'
          : 'To change a saved vendor credit, void it and enter it again.'}
      </p>
      <ForeignCurrencyFields fx={fx} total={credit.total} readOnly className="mt-4" />

      <SavedLines credit={credit} accountName={accountName} products={products.data ?? []} />

      <div className="mt-5 max-w-xl">
        <Label htmlFor="vc-memo">Memo</Label>
        <Textarea id="vc-memo" rows={2} readOnly value={credit.memo} />
      </div>

      <section ref={historyRef} tabIndex={-1} aria-label="Applied to" className="mt-6 pb-8 outline-none">
        <h2 className="text-base font-semibold">Applied to</h2>
        <FormAlert>{historyError}</FormAlert>
        {applications.isError || refunds.isError ? (
          <LoadError
            error={applications.error ?? refunds.error}
            onRetry={() => {
              void applications.refetch();
              void refunds.refetch();
            }}
          />
        ) : !applications.data || !refunds.data ? (
          <Loading label="Loading…" />
        ) : applications.data.length + refunds.data.length === 0 ? (
          <p className="mt-2 text-sm text-muted">This credit isn’t used on any bill or refund yet.</p>
        ) : (
          <table className="mt-2 w-full text-sm" aria-label="Credit used">
            <thead>
              <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
                <th className="py-2">Type</th>
                <th className="py-2">No.</th>
                <th className="py-2">Date</th>
                <th className="py-2 text-right">Amount</th>
                <th className="py-2">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {applications.data.map((a) => (
                <tr key={`a-${a.id}`} className="border-b border-border">
                  <td className="py-2">Bill</td>
                  <td className="py-2">{a.billNo}</td>
                  <td className="py-2" />
                  <td className="num py-2 text-right">{money(a.amount)}</td>
                  <td className="py-2 text-right">
                    {live && abilities.apply ? (
                      <Button
                        aria-label={`Remove credit from bill ${a.billNo}`}
                        onClick={() => void removeApplication(a.id)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {refunds.data.map((r) => (
                <tr key={`r-${r.id}`} className="border-b border-border">
                  <td className="py-2">Refund{r.voided ? ' (voided)' : ''}</td>
                  <td className="py-2">{r.referenceNo}</td>
                  <td className="num py-2">{formatDate(r.date)}</td>
                  <td className="num py-2 text-right">{money(r.voided ? 0 : r.amount)}</td>
                  <td className="py-2 text-right">
                    {live && !r.voided && abilities.refund && abilities.void ? (
                      <Button
                        aria-label={`Void refund ${r.referenceNo || formatDate(r.date)}`}
                        onClick={() => setVoidRefundId(r.id)}
                      >
                        Void
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Dialog open={dialog === 'apply'} onOpenChange={(o) => !o && setDialog(null)}>
        {dialog === 'apply' ? (
          <ApplyToBillsDialog
            credit={credit}
            onDone={async () => {
              setDialog(null);
              await invalidate();
              toast('Vendor credit applied.');
            }}
            onCancel={() => setDialog(null)}
          />
        ) : null}
      </Dialog>
      <Dialog open={dialog === 'refund'} onOpenChange={(o) => !o && setDialog(null)}>
        {dialog === 'refund' ? (
          <RecordRefundDialog
            credit={credit}
            accounts={accounts.data ?? []}
            undepositedIds={
              new Set((deposit.data ?? []).filter((a) => a.isUndepositedFunds).map((a) => a.id))
            }
            onDone={async () => {
              setDialog(null);
              await invalidate();
              toast('Refund recorded.');
            }}
            onCancel={() => setDialog(null)}
          />
        ) : null}
      </Dialog>
      <VoidTxnDialog
        open={dialog === 'void'}
        what="vendor credit"
        effect={VOID_EFFECT}
        onClose={() => setDialog(null)}
        onVoid={(reason) => vcs().voidVendorCredit(credit.id, reason)}
        onVoided={() => {
          setDialog(null);
          toast('The vendor credit is voided.');
          void invalidate();
        }}
        unapply={{ label: 'Show where it’s used', onClick: showHistory }}
      />
      <VoidTxnDialog
        open={voidRefundId !== null}
        what="refund"
        effect="The money goes back out of the account it went into, and the credit is available again."
        onClose={() => setVoidRefundId(null)}
        onVoid={(reason) => vcs().voidRefund(voidRefundId!, reason)}
        onVoided={() => {
          setVoidRefundId(null);
          toast('The refund is voided.');
          void invalidate();
        }}
      />
    </MoneyFormShell>
  );
}

function SavedLines({
  credit,
  accountName,
  products,
}: {
  credit: VendorCredit;
  accountName: (id: string) => string;
  products: PurchaseProduct[];
}) {
  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? '';
  return (
    <div className="mt-5 space-y-5">
      {credit.categoryLines.length ? (
        <table className="w-full text-sm" aria-label="Category details">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
              <th className="py-2">Category</th>
              <th className="py-2">Description</th>
              <th className="py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {credit.categoryLines.map((l, i) => (
              <tr key={i} className="border-b border-border">
                <td className="py-2">{accountName(l.accountId)}</td>
                <td className="py-2">{l.description}</td>
                <td className="num py-2 text-right">{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {credit.itemLines.length ? (
        <table className="w-full text-sm" aria-label="Item details">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
              <th className="py-2">Product or service</th>
              <th className="py-2">Description</th>
              <th className="py-2 text-right">Qty</th>
              <th className="py-2 text-right">Rate</th>
            </tr>
          </thead>
          <tbody>
            {credit.itemLines.map((l, i) => (
              <tr key={i} className="border-b border-border">
                <td className="py-2">{productName(l.productId)}</td>
                <td className="py-2">{l.description}</td>
                <td className="num py-2 text-right">{l.qty}</td>
                <td className="num py-2 text-right">{l.rate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

function ApplyToBillsDialog({
  credit,
  onDone,
  onCancel,
}: {
  credit: VendorCredit;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const open = useQuery(q.openBills());
  const bills: BillSummary[] = useMemo(
    () => (open.data ?? []).filter((b) => b.vendorId === credit.vendorId),
    [open.data, credit.vendorId],
  );
  const [texts, setTexts] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useInFlight();
  // Defaults: oldest bills first, until the credit runs out.
  const shown =
    texts ??
    Object.fromEntries(
      Object.entries(defaultApplication(bills, credit.vendorId, credit.remaining)).map(([id, c]) => [
        id,
        c ? formatMoney(c) : '',
      ]),
    );
  const amounts: Record<string, Cents | null> = Object.fromEntries(
    bills.map((b) => [b.id, (shown[b.id] ?? '').trim() ? parseMoney(shown[b.id]!) : 0]),
  );

  const apply = inFlight(async () => {
    const problems = applicationProblems(amounts, bills, credit.remaining);
    if (problems.length) {
      setError(problems.join(' '));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await vcs().applyToBills(
        credit.id,
        bills.map((b) => ({ billId: b.id, amount: amounts[b.id] ?? 0 })).filter((e) => e.amount > 0),
        newIdempotencyKey(),
      );
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  return (
    <DialogContent title="Apply to bills" className="w-[min(640px,92vw)]">
      <p className="text-sm text-muted">
        Credit left: <span className="num">{money(credit.remaining)}</span>. Choose how much of it each open
        bill takes.
      </p>
      {open.isError ? (
        <LoadError error={open.error} onRetry={() => void open.refetch()} />
      ) : !open.data ? (
        <Loading label="Loading open bills…" />
      ) : bills.length === 0 ? (
        <p className="mt-3 text-sm">This vendor has no open bills.</p>
      ) : (
        <table className="mt-3 w-full text-sm" aria-label="Open bills">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase text-muted">
              <th className="py-2">Bill</th>
              <th className="py-2">Due date</th>
              <th className="py-2 text-right">Open balance</th>
              <th className="w-36 py-2 text-right">Amount to apply</th>
            </tr>
          </thead>
          <tbody>
            {bills.map((b) => (
              <tr key={b.id} className="border-b border-border">
                <td className="py-1.5">{b.billNo || formatDate(b.billDate)}</td>
                <td className="num py-1.5">{formatDate(b.dueDate)}</td>
                <td className="num py-1.5 text-right">{money(b.balance)}</td>
                <td className="py-1">
                  <Input
                    aria-label={`Credit for bill ${b.billNo || b.id}`}
                    inputMode="decimal"
                    className="num h-8 text-right"
                    value={shown[b.id] ?? ''}
                    onChange={(e) => setTexts({ ...shown, [b.id]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy || bills.length === 0} onClick={() => void apply()}>
          {busy ? 'Applying…' : 'Apply'}
        </Button>
      </div>
    </DialogContent>
  );
}

function RecordRefundDialog({
  credit,
  accounts,
  undepositedIds,
  onDone,
  onCancel,
}: {
  credit: VendorCredit;
  accounts: Account[];
  undepositedIds: Set<string>;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const options = refundAccounts(accounts, undepositedIds);
  const [d, setD] = useState<RefundDraft>({
    accountId: defaultMoneyAccount(options, 'vendor-credit-refund'),
    date: todayIso(),
    amount: formatMoney(credit.remaining),
    referenceNo: '',
    description: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useInFlight();
  const set = (patch: Partial<RefundDraft>) => setD((cur) => ({ ...cur, ...patch }));

  const record = inFlight(async () => {
    const { input, errors: errs } = refundInput(d, credit.remaining);
    setErrors(errs);
    if (!input) return;
    setError(null);
    setBusy(true);
    try {
      await vcs().recordRefund(credit.id, input, newIdempotencyKey());
      rememberAccount('vendor-credit-refund', d.accountId);
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  });

  return (
    <DialogContent title="Record a refund" className="w-[min(480px,92vw)]">
      <p className="text-sm text-muted">
        Use this when the vendor pays the credit back instead of taking it off a bill.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3">
        <div>
          <Label htmlFor="vcr-account">Deposit to</Label>
          <Select
            id="vcr-account"
            value={d.accountId}
            aria-invalid={Boolean(errors.accountId) || undefined}
            onChange={(e) => set({ accountId: e.target.value })}
          >
            <option value="">Choose an account</option>
            {options.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
          <FieldError>{errors.accountId}</FieldError>
        </div>
        <div>
          <Label htmlFor="vcr-date">Refund date</Label>
          <DateField
            id="vcr-date"
            value={d.date}
            invalid={Boolean(errors.date)}
            onChange={(date) => set({ date })}
          />
          <FieldError>{errors.date}</FieldError>
        </div>
        <div>
          <Label htmlFor="vcr-amount">Amount</Label>
          <Input
            id="vcr-amount"
            inputMode="decimal"
            className="num text-right"
            value={d.amount}
            aria-invalid={Boolean(errors.amount) || undefined}
            onChange={(e) => set({ amount: e.target.value })}
          />
          <FieldError>{errors.amount}</FieldError>
        </div>
        {/* No Ref no. here: the engine's vendor-credit refund DTO has no reference no., so it would be dropped. */}
        <div>
          <Label htmlFor="vcr-desc">Description</Label>
          <Input id="vcr-desc" value={d.description} onChange={(e) => set({ description: e.target.value })} />
        </div>
      </div>
      <div className="mt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void record()}>
          {busy ? 'Saving…' : 'Record refund'}
        </Button>
      </div>
    </DialogContent>
  );
}
