/**
 * M7-3c: receive a vendor's open purchase orders on a bill, expense or check. The drawer lists the open lines with
 * the quantity (item lines) or amount (category lines) still to receive; the engine appends the picked lines on save.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { q } from '@/data/queries';
import type { PurchaseOrderDetail } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { openLines, pickedCents, pickedValueProblem, remainingText, type PickedPoLine } from './po-lines';

const th = 'px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-muted';
const qty = (n: number) => String(Number(n.toFixed(4)));

export function AddPurchaseOrdersDrawer({
  open,
  onOpenChange,
  title,
  orders,
  picked,
  onChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** "Add to bill", "Add to expense" or "Add to check". */
  title: string;
  orders: PurchaseOrderDetail[];
  picked: PickedPoLine[];
  onChange: (p: PickedPoLine[]) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const chosen = (lineId: string) => picked.find((p) => p.line.id === lineId);
  const valueOf = (l: PurchaseOrderDetail['lines'][number]) =>
    chosen(l.id)?.value ?? values[l.id] ?? remainingText(l);

  /** Adds lines with their typed (or remaining) value; a bad value stops and shows its error. */
  const add = (po: PurchaseOrderDetail, lines: PurchaseOrderDetail['lines']) => {
    const next = [...picked];
    const errs = { ...errors };
    for (const l of lines) {
      if (chosen(l.id)) continue;
      const value = valueOf(l);
      const problem = pickedValueProblem(l, value);
      if (problem) {
        errs[l.id] = problem;
        continue;
      }
      errs[l.id] = '';
      next.push({ poId: po.id, poNumber: po.poNumber, line: l, value });
    }
    setErrors(errs);
    onChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={title}>
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {orders.length === 0 ? (
            <p className="text-sm text-muted">This vendor has no open purchase orders.</p>
          ) : null}
          {orders.map((po) => {
            const lines = openLines(po);
            const label = `PO ${po.poNumber}`;
            const allPicked = lines.every((l) => chosen(l.id));
            return (
              <section
                key={po.id}
                className="rounded-md border border-border p-3 text-sm"
                aria-label={`Purchase order ${po.poNumber}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-medium">Purchase order {po.poNumber}</span>
                    <span className="ml-2 text-xs text-muted">{formatDate(po.poDate)}</span>
                  </div>
                  <span className="num">{formatMoney(po.total, { symbol: true })}</span>
                </div>
                <table className="mt-2 w-full" aria-label={`Open lines of ${label}`}>
                  <thead>
                    <tr className="border-b border-border">
                      <th className={th}>Description</th>
                      <th className={`${th} text-right`}>Ordered</th>
                      <th className={`${th} text-right`}>Received</th>
                      <th className={`${th} w-28 text-right`}>To receive</th>
                      <th className={th}>
                        <span className="sr-only">Add</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const item = l.lineType === 'item';
                      const name = `${label} line ${l.index}`;
                      const isChosen = Boolean(chosen(l.id));
                      return (
                        <tr key={l.id} className="border-b border-border align-top last:border-b-0">
                          <td className="px-2 py-1">{l.description || (item ? 'Item' : 'Category')}</td>
                          <td className="num px-2 py-1 text-right">
                            {item ? qty(l.quantity) : formatMoney(l.amount, { symbol: true })}
                          </td>
                          <td className="num px-2 py-1 text-right">
                            {item ? qty(l.receivedQuantity) : formatMoney(l.receivedAmount, { symbol: true })}
                          </td>
                          <td className="px-2 py-1">
                            <Input
                              aria-label={`${item ? 'Quantity' : 'Amount'} to receive, ${name}`}
                              inputMode="decimal"
                              className="num h-8 text-right"
                              value={valueOf(l)}
                              disabled={isChosen}
                              aria-invalid={errors[l.id] ? true : undefined}
                              onChange={(e) => {
                                setValues({ ...values, [l.id]: e.target.value });
                                setErrors({ ...errors, [l.id]: '' });
                              }}
                            />
                            {errors[l.id] ? <p className="mt-1 text-xs text-danger">{errors[l.id]}</p> : null}
                          </td>
                          <td className="px-2 py-1 text-right">
                            <Button
                              size="sm"
                              aria-label={`${isChosen ? 'Remove' : 'Add'} ${name}`}
                              onClick={() =>
                                isChosen ? onChange(picked.filter((p) => p.line.id !== l.id)) : add(po, [l])
                              }
                            >
                              {isChosen ? 'Remove' : 'Add'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {lines.length > 1 && !allPicked ? (
                  <Button
                    size="sm"
                    className="mt-2"
                    aria-label={`Add all of ${label}`}
                    onClick={() => add(po, lines)}
                  >
                    Add all
                  </Button>
                ) : null}
              </section>
            );
          })}
        </div>
      </SheetContent>
    </Dialog>
  );
}

/** Read-only rows for the picked purchase order lines; they are sent as `purchaseOrderLines`, not grid lines. */
export function PickedPoRows({
  picked,
  onRemove,
}: {
  picked: PickedPoLine[];
  onRemove: (lineId: string) => void;
}) {
  if (!picked.length) return null;
  return (
    <section className="mt-5">
      <h3 className="text-base font-semibold">From purchase orders</h3>
      <table className="mt-2 w-full text-sm" aria-label="Lines from purchase orders">
        <tbody>
          {picked.map((p) => (
            <tr key={p.line.id} className="border-b border-border">
              <td className="py-1">PO {p.poNumber}</td>
              <td className="py-1">{p.line.description}</td>
              <td className="num py-1 text-right">{p.line.lineType === 'item' ? `Qty ${p.value}` : ''}</td>
              <td className="num py-1 text-right">{formatMoney(pickedCents(p), { symbol: true })}</td>
              <td className="w-20 py-1 text-right">
                <button
                  type="button"
                  className="text-primary hover:underline"
                  aria-label={`Remove PO ${p.poNumber} line ${p.line.index}`}
                  onClick={() => onRemove(p.line.id)}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * The purchase order strip of a bill, expense or check form: a notice and "Add to …" button while the vendor has
 * open purchase orders, the drawer, and the picked lines. Nothing at all when the engine has no purchase orders.
 */
export function ReceivePurchaseOrders({
  vendorId,
  title,
  picked,
  onChange,
}: {
  /** The chosen vendor ('' or a customer payee: nothing shown). */
  vendorId: string;
  title: string;
  picked: PickedPoLine[];
  onChange: (p: PickedPoLine[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const enabled = useQuery(q.purchaseOrdersEnabled()).data === true;
  const orders = useQuery({
    ...q.purchaseOrders({ vendorId, status: 'open' }),
    enabled: enabled && Boolean(vendorId),
  }).data;
  const available = (orders ?? []).filter((po) => openLines(po).length > 0);
  if (!enabled || !vendorId) return null;
  return (
    <>
      {available.length ? (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-2 text-sm">
          <span>
            This vendor has {available.length} open purchase {available.length === 1 ? 'order' : 'orders'}.
          </span>
          <Button size="sm" onClick={() => setOpen(true)}>
            {title}
          </Button>
        </div>
      ) : null}
      <AddPurchaseOrdersDrawer
        open={open}
        onOpenChange={setOpen}
        title={title}
        orders={available}
        picked={picked}
        onChange={onChange}
      />
    </>
  );
}

/** "Linked: PO 1004" on a saved bill or expense, linking to each purchase order it received. */
export function LinkedPurchaseOrdersNote({
  documentType,
  id,
}: {
  documentType: 'bill' | 'expense';
  id: string;
}) {
  const enabled = useQuery(q.purchaseOrdersEnabled()).data === true;
  const linked = useQuery({ ...q.linkedPurchaseOrders(documentType, id), enabled }).data;
  if (!linked?.length) return null;
  return (
    <p className="mb-3 text-sm text-muted">
      Linked:{' '}
      {linked.map((po, i) => (
        <span key={po.id}>
          {i > 0 ? ', ' : ''}
          <Link
            to="/purchase-orders/$id"
            params={{ id: po.id }}
            className="font-medium text-primary hover:underline"
          >
            PO {po.poNumber}
          </Link>
        </span>
      ))}
    </p>
  );
}
