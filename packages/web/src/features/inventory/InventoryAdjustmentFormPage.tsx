import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ADJUSTMENT_KEYS, adjustmentQueries, belowZeroLines, iads } from '@/data/inventory-adjustments';
import { q } from '@/data/queries';
import { newIdempotencyKey } from '@/data/sales-forms';
import type { Item } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { DateField, FieldError } from '@/features/expenses/purchase-form';
import {
  BigAmount,
  FormAlert,
  MoneyFormShell,
  ReadField,
  useClose,
  ViewFooter,
} from '@/features/money/MoneyFormShell';
import { accountTypeLabel } from '@/lib/accounts';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate, todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useInFlight } from '@/lib/use-in-flight';
import {
  adjustmentAccounts,
  adjustmentDirty,
  adjustmentProblems,
  belowZeroRowErrors,
  blankAdjRow,
  defaultAdjustmentAccount,
  inventoryItems,
  parseQty,
  pickItem,
  setChange,
  setNewQty,
  toAdjustmentInput,
  type AdjRow,
} from './adjustment-logic';

const icon = <Boxes className="size-5 text-primary" />;
const qtyText = (n: number | null | undefined) =>
  n === null || n === undefined ? '' : new Intl.NumberFormat('en-US').format(n);
const blankRows = () => [blankAdjRow(), blankAdjRow()];

/**
 * Inventory qty adjustment (spec 2.x "+ New / Other"): header, a grid of products with Qty on hand, New qty and
 * Change in qty kept in sync, Unit cost on increases, and Memo. Every line posts in one engine transaction.
 */
export function InventoryAdjustmentFormPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const back = useClose('/inventory-adjustments');
  const search = useSearch({ strict: false }) as { itemId?: string | number };
  const items = useQuery(q.items());
  const accounts = useQuery(q.accounts());

  const [date, setDate] = useState(todayIso());
  const [referenceNo, setReferenceNo] = useState('');
  const [accountId, setAccountId] = useState('');
  const [rows, setRows] = useState<AdjRow[]>(blankRows);
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const idemKey = useRef(newIdempotencyKey());

  const products = useMemo(() => inventoryItems(items.data ?? []), [items.data]);
  const byId = useMemo(() => new Map(products.map((i) => [i.id, i])), [products]);
  const productOptions = useMemo<ComboOption[]>(
    () => products.map((i) => ({ value: i.id, label: i.name, sub: i.sku ? `SKU ${i.sku}` : '' })),
    [products],
  );
  const accountOptions = useMemo<ComboOption[]>(
    () =>
      adjustmentAccounts(accounts.data ?? []).map((a) => ({
        value: a.id,
        label: a.name,
        sub: accountTypeLabel(a.accountType),
      })),
    [accounts.data],
  );

  // Preselect the adjustment account, and the product the Products row action passed in.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !accounts.data || !items.data) return;
    prefilled.current = true;
    setAccountId(defaultAdjustmentAccount(accounts.data));
    const item = search.itemId !== undefined ? byId.get(String(search.itemId)) : undefined;
    if (item) setRows([pickItem(blankAdjRow(), item), blankAdjRow()]);
  }, [accounts.data, items.data, byId, search.itemId]);

  const dirty = adjustmentDirty({ referenceNo, memo, rows });
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const close = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    back();
  };

  const onHand = (r: AdjRow) => byId.get(r.itemId)?.qtyOnHand ?? 0;
  const update = (key: string, fn: (r: AdjRow) => AdjRow) => {
    setRows((rs) => rs.map((r) => (r.key === key ? fn(r) : r)));
    setRowErrors(({ [key]: _gone, ...rest }) => rest);
  };
  const changeItem = (key: string, itemId: string) => {
    const item = byId.get(itemId);
    update(key, (r) => (item ? pickItem(r, item) : { ...blankAdjRow(), key: r.key }));
    // Keep a free line at the end.
    setRows((rs) => (rs[rs.length - 1]?.itemId ? [...rs, blankAdjRow()] : rs));
  };

  const totalValue = rows.reduce((sum, r) => {
    const change = parseQty(r.change);
    if (!change || Number.isNaN(change)) return sum;
    const item = byId.get(r.itemId);
    const cost = change > 0 ? Math.round(Number(r.unitCost || 0) * 100) : (item?.cost ?? 0);
    return sum + change * (Number.isFinite(cost) ? cost : 0);
  }, 0);

  const clear = () => {
    setReferenceNo('');
    setRows(blankRows());
    setMemo('');
    setErrors({});
    setRowErrors({});
    setServerError(null);
    idemKey.current = newIdempotencyKey();
  };

  const inFlight = useInFlight();
  const save = inFlight(async (action: 'new' | 'close') => {
    setServerError(null);
    const p = adjustmentProblems({ date, accountId, rows, items: products });
    setErrors(p.errors);
    setRowErrors(p.rowErrors);
    if (Object.keys(p.errors).length || Object.keys(p.rowErrors).length) return;
    setSaving(true);
    try {
      const input = toAdjustmentInput({ date, accountId, referenceNo, memo, rows });
      const { ids } = await iads().create(input, idemKey.current);
      await Promise.all(ADJUSTMENT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      const n = input.lines.length;
      toast(
        `Inventory qty adjustment saved (${n} ${n === 1 ? 'product' : 'products'}).${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (action === 'new') clear();
      else if (ids.length === 1) void navigate({ to: `/inventory-adjustments/${ids[0]}`, replace: true });
      else void navigate({ to: '/inventory-adjustments', replace: true });
    } catch (err) {
      const below = belowZeroLines(err);
      if (below.length) setRowErrors(belowZeroRowErrors(below, rows));
      else if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });
  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);

  const failed = items.error ?? accounts.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void items.refetch();
          void accounts.refetch();
        }}
      />
    );
  if (!items.data || !accounts.data) return <Loading label="Loading…" />;

  return (
    <MoneyFormShell
      title="Inventory qty adjustment"
      icon={icon}
      sample={sample}
      onClose={close}
      onSubmit={() => void save('close')}
      footer={
        <>
          <Button variant="footer" onClick={close}>
            Cancel
          </Button>
          <Button variant="footer" onClick={clear}>
            Clear
          </Button>
          <div className="ml-auto flex gap-2">
            <Button variant="footer" onClick={() => void save('new')} disabled={saving}>
              Save and new
            </Button>
            <Button variant="footer-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save and close'}
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex flex-wrap gap-4">
          <div className="w-48">
            <Label htmlFor="ia-date">Adjustment date</Label>
            <DateField id="ia-date" value={date} onChange={setDate} invalid={Boolean(errors.date)} />
            <FieldError>{errors.date}</FieldError>
          </div>
          <div className="w-48">
            <Label htmlFor="ia-ref">Reference no.</Label>
            <Input id="ia-ref" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
          </div>
          <div className="w-80">
            <Label htmlFor="ia-account">Inventory adjustment account</Label>
            <Combobox
              id="ia-account"
              ariaLabel="Inventory adjustment account"
              placeholder="Choose an account"
              options={accountOptions}
              value={accountId}
              onChange={setAccountId}
              invalid={Boolean(errors.accountId)}
            />
            <FieldError>{errors.accountId}</FieldError>
          </div>
        </div>
        <BigAmount label="Change in value">{formatMoney(totalValue, { symbol: true })}</BigAmount>
      </div>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-sm" aria-label="Adjustment lines">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-left">
              <th className="w-8 px-2 py-2 font-semibold">#</th>
              <th className="w-64 px-2 py-2 font-semibold">Product</th>
              <th className="px-2 py-2 font-semibold">Description</th>
              <th className="w-28 px-2 py-2 text-right font-semibold">Qty on hand</th>
              <th className="w-28 px-2 py-2 text-right font-semibold">New qty</th>
              <th className="w-28 px-2 py-2 text-right font-semibold">Change in qty</th>
              <th className="w-32 px-2 py-2 text-right font-semibold">Unit cost</th>
              <th className="w-10 px-2 py-2">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const item: Item | undefined = byId.get(r.itemId);
              const change = parseQty(r.change);
              const increase = change !== null && change > 0;
              const n = i + 1;
              return (
                <tr key={r.key} className="border-b border-border align-top">
                  <td className="num px-2 py-2 text-muted">{n}</td>
                  <td className="px-2 py-1">
                    <Combobox
                      ariaLabel={`Product, line ${n}`}
                      placeholder="Choose a product"
                      options={productOptions}
                      value={r.itemId}
                      onChange={(v) => changeItem(r.key, v)}
                    />
                    {rowErrors[r.key] ? (
                      <p role="alert" className="mt-1 text-xs text-danger" data-testid={`line-error-${n}`}>
                        {rowErrors[r.key]}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Description, line ${n}`}
                      value={r.description}
                      onChange={(e) => update(r.key, (x) => ({ ...x, description: e.target.value }))}
                    />
                  </td>
                  <td className="num px-2 py-2 text-right" data-testid={`on-hand-${n}`}>
                    {item ? qtyText(item.qtyOnHand ?? 0) : ''}
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`New qty, line ${n}`}
                      inputMode="numeric"
                      className="text-right"
                      disabled={!item}
                      value={r.newQty}
                      onChange={(e) => update(r.key, (x) => setNewQty(x, e.target.value, onHand(x)))}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Change in qty, line ${n}`}
                      inputMode="numeric"
                      className="text-right"
                      disabled={!item}
                      value={r.change}
                      onChange={(e) => update(r.key, (x) => setChange(x, e.target.value, onHand(x)))}
                    />
                  </td>
                  <td className="px-2 py-1">
                    {increase ? (
                      <Input
                        aria-label={`Unit cost, line ${n}`}
                        inputMode="decimal"
                        className="text-right"
                        value={r.unitCost}
                        onChange={(e) => update(r.key, (x) => ({ ...x, unitCost: e.target.value }))}
                      />
                    ) : null}
                  </td>
                  <td className="px-2 py-1 text-right">
                    <button
                      type="button"
                      className="rounded-sm p-1.5 text-muted hover:bg-surface-hover"
                      aria-label={`Remove line ${n}`}
                      onClick={() =>
                        setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : blankRows()))
                      }
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mt-2 flex gap-2">
          <Button variant="secondary" onClick={() => setRows((rs) => [...rs, blankAdjRow()])}>
            Add lines
          </Button>
          <Button variant="secondary" onClick={() => setRows(blankRows())}>
            Clear all lines
          </Button>
        </div>
        <FieldError>{errors.lines}</FieldError>
        {products.length === 0 ? (
          <p className="mt-2 text-sm text-muted" role="note">
            There are no inventory products yet. Add one in Products and services, with Inventory as its type.
          </p>
        ) : null}
      </div>

      <div className="mt-6 grid gap-8 pb-8 md:grid-cols-[1fr_340px]">
        <div>
          <Label htmlFor="ia-memo">Memo</Label>
          <Textarea id="ia-memo" rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
        <div>
          <FormAlert>{serverError}</FormAlert>
        </div>
      </div>
    </MoneyFormShell>
  );
}

/** A saved adjustment, read-only, with Void (corrections are a void and a new adjustment). */
export function InventoryAdjustmentViewPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const sample = useIsSampleData();
  const queryClient = useQueryClient();
  const close = useClose('/inventory-adjustments');
  const doc = useQuery(adjustmentQueries.one(id));
  const items = useQuery(q.items());
  const accounts = useQuery(q.accounts());

  const failed = doc.error ?? items.error ?? accounts.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void doc.refetch();
          void items.refetch();
          void accounts.refetch();
        }}
      />
    );
  if (!doc.data || !items.data || !accounts.data) return <Loading label="Loading…" />;
  const a = doc.data;
  const voided = a.status === 'voided';
  // A decrease is valued by the engine's cost job at average cost; the entry itself carries no cost.
  const atAverage = a.type === 'decrement' && a.value === 0 && !voided;
  const itemName = a.itemName || items.data.find((i) => i.id === a.itemId)?.name || '';
  const accountName =
    a.adjustmentAccountName || accounts.data.find((x) => x.id === a.adjustmentAccountId)?.name || '';

  return (
    <MoneyFormShell
      title="Inventory qty adjustment"
      icon={icon}
      sample={sample}
      voided={voided}
      onClose={close}
      footer={
        <ViewFooter
          what="adjustment"
          voided={voided}
          ability={['InventoryAdjustment', 'Delete']}
          onClose={close}
          onVoid={async () => {
            await iads().void(a.id);
            await Promise.all(ADJUSTMENT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
          }}
        />
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid w-full max-w-2xl grid-cols-2 gap-4 md:grid-cols-3">
          <ReadField label="Adjustment date">{formatDate(a.date)}</ReadField>
          <ReadField label="Reference no.">{a.referenceNo}</ReadField>
          <ReadField label="Inventory adjustment account">{accountName}</ReadField>
        </div>
        <BigAmount label="Change in value">
          <span data-testid="doc-amount">
            {atAverage ? 'Average cost' : formatMoney(a.value, { symbol: true })}
          </span>
        </BigAmount>
      </div>
      <table className="mt-6 w-full border-collapse text-sm" aria-label="Adjustment lines">
        <thead>
          <tr className="border-b border-border bg-surface-2 text-left">
            <th className="px-2 py-2 font-semibold">#</th>
            <th className="px-2 py-2 font-semibold">Product</th>
            <th className="px-2 py-2 text-right font-semibold">Change in qty</th>
            <th className="px-2 py-2 text-right font-semibold">Unit cost</th>
            <th className="px-2 py-2 text-right font-semibold">Value</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-border">
            <td className="num px-2 py-2 text-muted">1</td>
            <td className="px-2 py-2">{itemName}</td>
            <td className="num px-2 py-2 text-right" data-testid="doc-change">
              {a.quantityChange > 0 ? `+${a.quantityChange}` : String(a.quantityChange)}
            </td>
            <td className="num px-2 py-2 text-right">
              {atAverage ? 'Average cost' : formatMoney(a.unitCost)}
            </td>
            <td className="num px-2 py-2 text-right">{atAverage ? '' : formatMoney(a.value)}</td>
          </tr>
        </tbody>
      </table>
      {voided ? (
        <p className="mt-3 text-sm text-muted" role="note">
          This adjustment is voided: its quantity and value no longer count. Enter a new adjustment if you
          need one.
        </p>
      ) : null}
      <div className="mt-6 grid max-w-2xl grid-cols-2 gap-4">
        <ReadField label="Memo">{a.memo}</ReadField>
      </div>
    </MoneyFormShell>
  );
}
