import { useMemo, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Package, Wrench, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ITEM_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account, Item, ItemType, Preferences } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { accountTree } from '@/lib/accounts';
import {
  changeType,
  emptyProduct,
  EXPENSE_TYPES,
  INCOME_TYPES,
  INVENTORY_TYPES,
  ITEM_TYPE_HELP,
  ITEM_TYPE_LABELS,
  itemToForm,
  toItemInput,
  validateProduct,
  type ItemAccountDefaults,
  type ProductFormValues,
} from './product-schema';

/** G39: the default accounts saved in Settings → Sales → Products and services. */
const itemDefaults = (p: Preferences | undefined): ItemAccountDefaults => ({
  incomeAccountId: p?.itemIncomeAccountId,
  costAccountId: p?.itemCostAccountId,
  inventoryAccountId: p?.itemInventoryAccountId,
});

/** New / edit product or service (spec 4.3 item form). `item` null = new (starts on the type chooser). */
export function ProductFormDialog({
  open,
  onOpenChange,
  item,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: Item | null;
  /** Called with the id of the saved item (a form that opened this to add one can then use it). */
  onSaved?: (id: string) => void;
}) {
  const [type, setType] = useState<ItemType | null>(null);
  const change = (o: boolean) => {
    if (!o) setType(null);
    onOpenChange(o);
  };
  const chosen = item ? item.type : type;
  // A new item waits for the saved default accounts; a failed read falls back to the automatic ones.
  const prefs = useQuery({ ...q.preferences(), enabled: open && !item });
  const prefsReady = Boolean(item) || prefs.data !== undefined || prefs.isError;
  return (
    <Dialog open={open} onOpenChange={change}>
      {open ? (
        <DialogContent
          title={
            item
              ? 'Edit product/service'
              : chosen
                ? `New ${ITEM_TYPE_LABELS[chosen].toLowerCase()} item`
                : 'Product/service information'
          }
          className="w-[min(820px,94vw)]"
        >
          {chosen && !prefsReady ? (
            <Loading label="Loading item defaults…" />
          ) : chosen ? (
            <ProductForm
              key={item?.id ?? `new-${chosen}`}
              item={item}
              initialType={chosen}
              defaults={itemDefaults(prefs.data)}
              onSaved={onSaved}
              onDone={() => change(false)}
            />
          ) : (
            <TypeChooser onChoose={setType} />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

const TYPE_ICONS: Record<ItemType, typeof Package> = {
  inventory: Boxes,
  'non-inventory': Package,
  service: Wrench,
};

function TypeChooser({ onChoose }: { onChoose: (t: ItemType) => void }) {
  return (
    <div className="space-y-2" role="list" aria-label="Choose a type">
      {(['inventory', 'non-inventory', 'service'] as ItemType[]).map((t) => {
        const Icon = TYPE_ICONS[t];
        return (
          <button
            key={t}
            type="button"
            role="listitem"
            onClick={() => onChoose(t)}
            className="flex w-full items-start gap-3 rounded-md border border-border bg-surface p-3 text-left hover:border-primary hover:bg-surface-hover"
          >
            <Icon className="mt-0.5 size-5 text-primary" />
            <span>
              <span className="block font-medium">{ITEM_TYPE_LABELS[t]}</span>
              <span className="block text-sm text-muted">{ITEM_TYPE_HELP[t]}</span>
            </span>
          </button>
        );
      })}
      <div
        role="listitem"
        aria-disabled="true"
        className="flex w-full items-start gap-3 rounded-md border border-border bg-surface-2 p-3 text-muted"
      >
        <Layers className="mt-0.5 size-5" />
        <span>
          <span className="block font-medium">Bundle</span>
          <span className="block text-sm">Not available yet.</span>
        </span>
      </div>
    </div>
  );
}

function Err({ children }: { children?: string }) {
  return children ? <p className="mt-1 text-xs text-danger">{children}</p> : null;
}

function AccountSelect({
  id,
  accounts,
  all,
  value,
  invalid,
  onChange,
}: {
  id: string;
  accounts: Account[];
  all: Account[];
  value: string;
  invalid: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <Select id={id} value={value} aria-invalid={invalid} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose an account</option>
      {accountTree(accounts, all).map((a) => (
        <option key={a.id} value={a.id}>
          {a.fullName}
        </option>
      ))}
    </Select>
  );
}

function ProductForm({
  item,
  initialType,
  defaults: saved,
  onDone,
  onSaved,
}: {
  item: Item | null;
  initialType: ItemType;
  defaults: ItemAccountDefaults;
  onDone: () => void;
  onSaved?: (id: string) => void;
}) {
  const toast = useToast();
  const cf = useCustomFieldValues('Item', item?.id ?? undefined);
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const { data: accounts = [] } = useQuery(q.accounts());
  const { data: taxRates = [] } = useQuery(q.taxRates());
  const [v, setV] = useState<ProductFormValues>(() =>
    item ? itemToForm(item) : emptyProduct(initialType, accounts, saved),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The item this form edits. A new item whose custom fields fail to save stays open on its new id.
  const [savedId, setSavedId] = useState<string | null>(item?.id ?? null);
  const set = (patch: Partial<ProductFormValues>) => setV((cur) => ({ ...cur, ...patch }));

  // Accounts can load after the dialog opened: fill the defaults then.
  const { incomeAccountId: si, costAccountId: sc, inventoryAccountId: sv } = saved;
  const defaults = useMemo(
    () => emptyProduct(v.type, accounts, { incomeAccountId: si, costAccountId: sc, inventoryAccountId: sv }),
    [v.type, accounts, si, sc, sv],
  );
  const val = {
    ...v,
    incomeAccountId: v.incomeAccountId || (item ? '' : defaults.incomeAccountId),
    expenseAccountId: v.expenseAccountId || (item ? '' : defaults.expenseAccountId),
    inventoryAccountId: v.inventoryAccountId || (item ? '' : defaults.inventoryAccountId),
  };
  const pick = (types: string[], current: string) =>
    accounts.filter((a) => types.includes(a.accountType) && (a.active || a.id === current));
  const inventory = val.type === 'inventory';

  const save = async () => {
    setServerError(null);
    const errs = validateProduct(val);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const cfProblem = cf.check();
    if (cfProblem) {
      setServerError(cfProblem);
      return;
    }
    setSaving(true);
    try {
      const savedItem = await ds().saveItem(savedId, toItemInput(val));
      const cfError = await cf.save(savedItem.id);
      await Promise.all(ITEM_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Product/service “${val.name.trim()}” saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      if (cfError) {
        // The item saved; stay open on it so the values can be retried.
        setSavedId(savedItem.id);
        toast(cfError, 'error');
        return;
      }
      onSaved?.(savedItem.id);
      onDone();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      aria-label={item ? 'Edit product/service' : 'New product/service'}
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation(); // the dialog opens over document forms; its submit must not reach them
        void save();
      }}
    >
      <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <Label htmlFor="item-type">Type</Label>
            <Select
              id="item-type"
              value={val.type}
              onChange={(e) => setV((cur) => changeType(cur, e.target.value as ItemType, accounts, saved))}
            >
              {(['inventory', 'non-inventory', 'service'] as ItemType[]).map((t) => (
                <option key={t} value={t}>
                  {ITEM_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </div>
          <div />
          <div>
            <Label htmlFor="item-name">Name</Label>
            <Input
              id="item-name"
              value={val.name}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => set({ name: e.target.value })}
            />
            <Err>{errors.name}</Err>
          </div>
          <div>
            <Label htmlFor="item-sku">SKU</Label>
            <Input
              id="item-sku"
              value={val.sku}
              aria-invalid={Boolean(errors.sku || errors.code)}
              onChange={(e) => set({ sku: e.target.value })}
            />
            <Err>{errors.sku ?? errors.code}</Err>
          </div>
          <div>
            <Label htmlFor="item-category">Category</Label>
            <Select id="item-category" disabled>
              <option>Not available yet</option>
            </Select>
          </div>
        </div>

        {inventory ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <Label htmlFor="item-qoh">Initial quantity on hand</Label>
              <Input id="item-qoh" disabled value={item?.qtyOnHand ?? ''} placeholder="0" />
              <p className="mt-1 text-xs text-muted">
                Use an inventory quantity adjustment to set quantities.
              </p>
            </div>
            <div>
              <Label htmlFor="item-reorder">Reorder point</Label>
              <Input
                id="item-reorder"
                inputMode="decimal"
                value={val.reorderPoint}
                aria-invalid={Boolean(errors.reorderPoint)}
                onChange={(e) => set({ reorderPoint: e.target.value })}
              />
              <Err>{errors.reorderPoint}</Err>
            </div>
            <div>
              <Label htmlFor="item-inv-account">Inventory asset account</Label>
              <AccountSelect
                id="item-inv-account"
                accounts={pick(INVENTORY_TYPES, val.inventoryAccountId)}
                all={accounts}
                value={val.inventoryAccountId}
                invalid={Boolean(errors.inventoryAccountId)}
                onChange={(inventoryAccountId) => set({ inventoryAccountId })}
              />
              <Err>{errors.inventoryAccountId}</Err>
            </div>
          </div>
        ) : null}

        <section className="rounded-md border border-border p-3">
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox
              checked={val.sellable}
              disabled={inventory}
              onCheckedChange={(c) => set({ sellable: c === true })}
              aria-label="Sold to customers"
            />
            Sold to customers
          </label>
          <Err>{errors.sellable}</Err>
          {val.sellable ? (
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="md:col-span-2">
                <Label htmlFor="item-sales-desc">Sales description</Label>
                <Textarea
                  id="item-sales-desc"
                  rows={2}
                  value={val.salesDescription}
                  onChange={(e) => set({ salesDescription: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="item-price">Sales price/rate</Label>
                <Input
                  id="item-price"
                  inputMode="decimal"
                  className="num"
                  value={val.salesPrice}
                  aria-invalid={Boolean(errors.salesPrice || errors.sellPrice)}
                  onChange={(e) => set({ salesPrice: e.target.value })}
                />
                <Err>{errors.salesPrice ?? errors.sellPrice}</Err>
              </div>
              <div>
                <Label htmlFor="item-income">Income account</Label>
                <AccountSelect
                  id="item-income"
                  accounts={pick(INCOME_TYPES, val.incomeAccountId)}
                  all={accounts}
                  value={val.incomeAccountId}
                  invalid={Boolean(errors.incomeAccountId || errors.sellAccountId)}
                  onChange={(incomeAccountId) => set({ incomeAccountId })}
                />
                <Err>{errors.incomeAccountId ?? errors.sellAccountId}</Err>
              </div>
              <div>
                <Label htmlFor="item-tax">Sales tax</Label>
                <Select
                  id="item-tax"
                  value={val.salesTaxRateId}
                  onChange={(e) => set({ salesTaxRateId: e.target.value })}
                >
                  {taxRates.length === 0 ? <option value="">No sales tax</option> : null}
                  {taxRates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          ) : null}
        </section>

        <section className="rounded-md border border-border p-3">
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox
              checked={val.purchasable}
              disabled={inventory}
              onCheckedChange={(c) => set({ purchasable: c === true })}
              aria-label="Bought from vendors"
            />
            Bought from vendors
          </label>
          {val.purchasable ? (
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="md:col-span-2">
                <Label htmlFor="item-purchase-desc">Purchase description</Label>
                <Textarea
                  id="item-purchase-desc"
                  rows={2}
                  value={val.purchaseDescription}
                  onChange={(e) => set({ purchaseDescription: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="item-cost">Cost</Label>
                <Input
                  id="item-cost"
                  inputMode="decimal"
                  className="num"
                  value={val.cost}
                  aria-invalid={Boolean(errors.cost || errors.costPrice)}
                  onChange={(e) => set({ cost: e.target.value })}
                />
                <Err>{errors.cost ?? errors.costPrice}</Err>
              </div>
              <div>
                <Label htmlFor="item-expense">Expense account</Label>
                <AccountSelect
                  id="item-expense"
                  accounts={pick(EXPENSE_TYPES, val.expenseAccountId)}
                  all={accounts}
                  value={val.expenseAccountId}
                  invalid={Boolean(errors.expenseAccountId || errors.costAccountId)}
                  onChange={(expenseAccountId) => set({ expenseAccountId })}
                />
                <Err>{errors.expenseAccountId ?? errors.costAccountId}</Err>
                {inventory ? (
                  <p className="mt-1 text-xs text-muted">Usually Cost of Goods Sold for inventory items.</p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="item-vendor">Preferred vendor</Label>
                <Select id="item-vendor" disabled>
                  <option>Not available yet</option>
                </Select>
              </div>
            </div>
          ) : null}
        </section>
      </div>
      <CustomFieldsBlock state={cf} title="Additional info" />
      <div className="mt-4">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save and close'}
        </Button>
      </div>
    </form>
  );
}
