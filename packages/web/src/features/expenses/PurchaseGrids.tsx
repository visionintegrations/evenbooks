import { useState } from 'react';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboOption } from '@/components/ui/combobox';
import { Input, Select } from '@/components/ui/input';
import type { DimensionOption, PurchaseProduct } from '@/data/types';
import { formatMoney, SUB_CENT_WARNING } from '@/lib/money';
import {
  cell,
  categoryCents,
  formatMoneyCell,
  itemCents,
  itemSubCent,
  newCategoryRow,
  newItemRow,
  type CategoryRow,
  type ItemRow,
} from './purchase-lines';

/** Class column options, or null when the column is hidden (A2 off or classes per transaction). */
export type ClassColumn = DimensionOption[] | null;

const th = 'h-9 px-2 text-left text-xs font-semibold uppercase tracking-wide text-muted';

/** Collapsible grid section with QBO's "Category details" / "Item details" heading. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="mt-5">
      <button
        type="button"
        className="flex items-center gap-1 text-base font-semibold"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        {title}
      </button>
      {open ? children : null}
    </section>
  );
}

/** Typing something into the last row adds a new blank row (spec 3.0). */
function withTrailingRow<T extends { key: string }>(
  rows: T[],
  index: number,
  patch: Partial<T>,
  blank: () => T,
): T[] {
  const typed = Object.values(patch).some((v) => typeof v === 'string' && v.trim() !== '');
  return index === rows.length - 1 && typed ? [...rows, blank()] : rows;
}

function ClassCell({
  options,
  value,
  label,
  onChange,
}: {
  options: DimensionOption[];
  value: string;
  label: string;
  onChange: (v: string) => void;
}) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </Select>
  );
}

export function CategoryGrid({
  rows,
  onChange,
  accounts,
  classes,
}: {
  rows: CategoryRow[];
  onChange: (rows: CategoryRow[]) => void;
  accounts: ComboOption[];
  classes: ClassColumn;
}) {
  const set = (i: number, patch: Partial<CategoryRow>) =>
    onChange(
      withTrailingRow(
        rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
        i,
        patch,
        newCategoryRow,
      ),
    );
  return (
    <Section title="Category details">
      <div className="mt-2 overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full min-w-[760px] border-collapse text-sm" aria-label="Category details">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              <th className={`${th} w-10 text-center`}>#</th>
              <th className={`${th} w-72`}>Category</th>
              <th className={th}>Description</th>
              <th className={`${th} w-36 text-right`}>Amount</th>
              {classes ? <th className={`${th} w-40`}>Class</th> : null}
              <th className="w-10">
                <span className="sr-only">Delete</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="border-b border-border last:border-b-0">
                <td className="num text-center text-muted">{i + 1}</td>
                <td className="px-2 py-1">
                  <Combobox
                    ariaLabel={`Category, line ${i + 1}`}
                    options={accounts}
                    value={r.accountId}
                    onChange={(accountId) => set(i, { accountId })}
                  />
                </td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Description, line ${i + 1}`}
                    value={r.description}
                    onChange={(e) => set(i, { description: e.target.value })}
                  />
                </td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Amount, line ${i + 1}`}
                    inputMode="decimal"
                    className="num text-right"
                    value={r.amount}
                    onChange={(e) => set(i, { amount: e.target.value })}
                    onBlur={() => set(i, { amount: formatMoneyCell(r.amount) })}
                  />
                </td>
                {classes ? (
                  <td className="px-2 py-1">
                    <ClassCell
                      options={classes}
                      label={`Class, line ${i + 1}`}
                      value={r.classId}
                      onChange={(classId) => set(i, { classId })}
                    />
                  </td>
                ) : null}
                <td className="text-center">
                  <button
                    type="button"
                    aria-label={`Delete line ${i + 1}`}
                    className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                    onClick={() => {
                      const next = rows.filter((_, j) => j !== i);
                      onChange(next.length ? next : [newCategoryRow()]);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" onClick={() => onChange([...rows, newCategoryRow(), newCategoryRow()])}>
          Add lines
        </Button>
        <Button size="sm" onClick={() => onChange([newCategoryRow(), newCategoryRow()])}>
          Clear all lines
        </Button>
        <span className="ml-auto text-sm text-muted">
          Category total{' '}
          <span className="num font-medium text-fg">
            {formatMoney(
              rows.reduce((s, r) => s + categoryCents(r), 0),
              { symbol: true },
            )}
          </span>
        </span>
      </div>
    </Section>
  );
}

export function ItemGrid({
  rows,
  onChange,
  products,
  classes,
}: {
  rows: ItemRow[];
  onChange: (rows: ItemRow[]) => void;
  products: PurchaseProduct[];
  classes: ClassColumn;
}) {
  const set = (i: number, patch: Partial<ItemRow>) =>
    onChange(
      withTrailingRow(
        rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
        i,
        patch,
        newItemRow,
      ),
    );
  const options = products.map((p) => ({ value: p.id, label: p.name, sub: p.sku || undefined }));
  return (
    <Section title="Item details">
      <div className="mt-2 overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full min-w-[860px] border-collapse text-sm" aria-label="Item details">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              <th className={`${th} w-10 text-center`}>#</th>
              <th className={`${th} w-64`}>Product/Service</th>
              <th className={th}>Description</th>
              <th className={`${th} w-24 text-right`}>Qty</th>
              <th className={`${th} w-28 text-right`}>Rate</th>
              <th className={`${th} w-32 text-right`}>Amount</th>
              {classes ? <th className={`${th} w-40`}>Class</th> : null}
              <th className="w-10">
                <span className="sr-only">Delete</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="border-b border-border last:border-b-0">
                <td className="num text-center text-muted">{i + 1}</td>
                <td className="px-2 py-1">
                  <Combobox
                    ariaLabel={`Product or service, item line ${i + 1}`}
                    options={options}
                    value={r.productId}
                    onChange={(productId) => {
                      // Choosing a product fills description, qty 1 and its cost as the rate (spec 3.0).
                      const p = products.find((x) => x.id === productId);
                      set(i, {
                        productId,
                        description: p?.description || r.description,
                        qty: r.qty || '1',
                        rate: p ? (p.cost / 100).toFixed(2) : r.rate,
                      });
                    }}
                  />
                </td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Description, item line ${i + 1}`}
                    value={r.description}
                    onChange={(e) => set(i, { description: e.target.value })}
                  />
                </td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Quantity, item line ${i + 1}`}
                    inputMode="decimal"
                    className="num text-right"
                    value={r.qty}
                    onChange={(e) => set(i, { qty: e.target.value })}
                    onBlur={() => {
                      const n = cell(r.qty);
                      if (n !== null) set(i, { qty: String(Number(n.toFixed(4))) });
                    }}
                  />
                </td>
                <td className="px-2 py-1">
                  <Input
                    aria-label={`Rate, item line ${i + 1}`}
                    inputMode="decimal"
                    className="num text-right"
                    value={r.rate}
                    onChange={(e) => set(i, { rate: e.target.value })}
                    onBlur={() => {
                      const n = cell(r.rate);
                      if (n !== null) set(i, { rate: String(Number(n.toFixed(4))) });
                    }}
                  />
                </td>
                <td className="num px-2 text-right" aria-label={`Amount, item line ${i + 1}`}>
                  {r.productId || r.rate ? formatMoney(itemCents(r)) : ''}
                  {itemSubCent(r) ? (
                    <span role="note" className="block text-[11px] text-warning" title={SUB_CENT_WARNING}>
                      Fraction of a cent
                    </span>
                  ) : null}
                </td>
                {classes ? (
                  <td className="px-2 py-1">
                    <ClassCell
                      options={classes}
                      label={`Class, item line ${i + 1}`}
                      value={r.classId}
                      onChange={(classId) => set(i, { classId })}
                    />
                  </td>
                ) : null}
                <td className="text-center">
                  <button
                    type="button"
                    aria-label={`Delete item line ${i + 1}`}
                    className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                    onClick={() => {
                      const next = rows.filter((_, j) => j !== i);
                      onChange(next.length ? next : [newItemRow()]);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" onClick={() => onChange([...rows, newItemRow(), newItemRow()])}>
          Add lines
        </Button>
        <Button size="sm" onClick={() => onChange([newItemRow(), newItemRow()])}>
          Clear all lines
        </Button>
      </div>
    </Section>
  );
}
