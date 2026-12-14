/** B3 "Add to invoice": pick a customer's open delayed charges/credits; the engine adds them as lines on save. */
import { Button } from '@/components/ui/button';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import type { DelayedTxn } from '@/data/sales-docs';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { pickedRows, signedTotal, typeLabel } from './delayed-lines';

export function AddToInvoiceDrawer({
  open,
  onOpenChange,
  available,
  picked,
  onChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  available: DelayedTxn[];
  picked: DelayedTxn[];
  onChange: (p: DelayedTxn[]) => void;
}) {
  const isPicked = (id: string) => picked.some((t) => t.id === id);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Add to invoice">
        <ul className="flex-1 space-y-2 overflow-y-auto p-4">
          {available.map((t) => (
            <li key={t.id} className="rounded-md border border-border p-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="font-medium">
                  {typeLabel(t.type)} {t.number}
                </span>
                <span className="num">{formatMoney(signedTotal(t), { symbol: true })}</span>
              </div>
              <div className="text-xs text-muted">{formatDate(t.date)}</div>
              <Button
                size="sm"
                className="mt-2"
                onClick={() =>
                  onChange(isPicked(t.id) ? picked.filter((p) => p.id !== t.id) : [...picked, t])
                }
              >
                {isPicked(t.id) ? 'Remove' : 'Add'}
              </Button>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Dialog>
  );
}

/** Read-only rows for picked delayed charges/credits (credits negative). They are not sent as entries. */
export function PickedDelayedRows({
  picked,
  onRemove,
}: {
  picked: DelayedTxn[];
  onRemove: (id: string) => void;
}) {
  if (!picked.length) return null;
  return (
    <table className="mt-3 w-full text-sm" aria-label="Added delayed charges and credits">
      <tbody>
        {pickedRows(picked).map((r) => (
          <tr key={r.key} className="border-b border-border text-muted">
            <td className="py-1">{r.label}</td>
            <td className="py-1">{r.description}</td>
            <td className="num py-1 text-right">{formatMoney(r.amount, { symbol: true })}</td>
            <td className="w-20 py-1 text-right">
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => onRemove(r.key.split('-')[0]!)}
              >
                Remove
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
