/**
 * B3 "Add to invoice": pick a customer's open delayed charges/credits and (M7-3b) unbilled billable expenses; the
 * engine adds them as lines on save.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { DelayedTxn } from '@/data/sales-docs';
import type { BillableCharge, PickedCharge } from '@/data/types';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import {
  chargeAmountCents,
  formatPercentMilli,
  parsePercentMilli,
  pickedChargeRows,
  percentToMilli,
  sourceLabel,
} from './billable-lines';
import { pickedRows, signedTotal, typeLabel } from './delayed-lines';

export function AddToInvoiceDrawer({
  open,
  onOpenChange,
  available,
  picked,
  onChange,
  charges = [],
  pickedCharges = [],
  onChargesChange = () => {},
  defaultMarkupPercent = 0,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  available: DelayedTxn[];
  picked: DelayedTxn[];
  onChange: (p: DelayedTxn[]) => void;
  /** M7-3b: the customer's unbilled billable charges. */
  charges?: BillableCharge[];
  pickedCharges?: PickedCharge[];
  onChargesChange?: (p: PickedCharge[]) => void;
  /** Company default markup (Settings → Expenses); each charge's markup starts here. */
  defaultMarkupPercent?: number;
}) {
  const isPicked = (id: string) => picked.some((t) => t.id === id);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Add to invoice">
        {charges.length ? (
          <BillableChargesSection
            charges={charges}
            picked={pickedCharges}
            onChange={onChargesChange}
            defaultMarkupPercent={defaultMarkupPercent}
          />
        ) : null}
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

const th = 'px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-muted';

/**
 * "Billable expenses": each charge's markup % is editable until it is added (0-1000 %). M7-3d-c: a mileage
 * trip bills at the billable rate per mile, so it has no markup.
 */
function BillableChargesSection({
  charges,
  picked,
  onChange,
  defaultMarkupPercent,
}: {
  charges: BillableCharge[];
  picked: PickedCharge[];
  onChange: (p: PickedCharge[]) => void;
  defaultMarkupPercent: number;
}) {
  const [markups, setMarkups] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const defaultText = formatPercentMilli(percentToMilli(defaultMarkupPercent));
  return (
    <section className="border-b border-border p-4">
      <h3 className="mb-2 text-sm font-semibold">Billable expenses</h3>
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm" aria-label="Billable expenses">
          <thead>
            <tr className="border-b border-border">
              <th className={th}>Date</th>
              <th className={th}>Source</th>
              <th className={th}>Description</th>
              <th className={`${th} text-right`}>Cost</th>
              <th className={`${th} w-24 text-right`}>Markup %</th>
              <th className={`${th} text-right`}>Amount</th>
              <th className={th}>
                <span className="sr-only">Add</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {charges.map((c) => {
              const chosen = picked.find((p) => p.charge.id === c.id);
              const label = sourceLabel(c);
              const trip = c.sourceType === 'trip';
              const text = chosen ? formatPercentMilli(chosen.markupMilli) : (markups[c.id] ?? defaultText);
              const milli = trip ? 0 : parsePercentMilli(text);
              return (
                <tr key={c.id} className="border-b border-border align-top last:border-b-0">
                  <td className="px-2 py-1 whitespace-nowrap">{formatDate(c.sourceDate)}</td>
                  <td className="px-2 py-1 whitespace-nowrap">{label}</td>
                  <td className="px-2 py-1">{c.description ?? ''}</td>
                  <td className="num px-2 py-1 text-right">{formatMoney(c.cost, { symbol: true })}</td>
                  <td className="px-2 py-1">
                    {trip ? (
                      <span
                        className="block text-right text-xs text-muted"
                        title="Billed at the mileage rate"
                      >
                        None
                      </span>
                    ) : (
                      <Input
                        aria-label={`Markup %, ${label}`}
                        inputMode="decimal"
                        className="num h-8 text-right"
                        value={text}
                        disabled={Boolean(chosen)}
                        aria-invalid={errors[c.id] ? true : undefined}
                        onChange={(e) => {
                          setMarkups({ ...markups, [c.id]: e.target.value });
                          setErrors({ ...errors, [c.id]: '' });
                        }}
                      />
                    )}
                    {errors[c.id] ? <p className="mt-1 text-xs text-danger">{errors[c.id]}</p> : null}
                  </td>
                  <td className="num px-2 py-1 text-right">
                    {milli === null ? '—' : formatMoney(chargeAmountCents(c.cost, milli), { symbol: true })}
                  </td>
                  <td className="px-2 py-1 text-right">
                    <Button
                      size="sm"
                      onClick={() => {
                        if (chosen) return onChange(picked.filter((p) => p.charge.id !== c.id));
                        if (milli === null)
                          return setErrors({ ...errors, [c.id]: 'Enter a markup from 0 to 1000 %.' });
                        onChange([...picked, { charge: c, markupMilli: milli }]);
                      }}
                    >
                      {chosen ? 'Remove' : 'Add'}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Read-only invoice rows for picked billable expenses (cost + markup). They are not sent as entries. */
export function PickedChargeRows({
  picked,
  onRemove,
}: {
  picked: PickedCharge[];
  onRemove: (id: string) => void;
}) {
  if (!picked.length) return null;
  return (
    <table className="mt-3 w-full text-sm" aria-label="Added billable expenses">
      <tbody>
        {pickedChargeRows(picked).map((r) => (
          <tr key={r.id} className="border-b border-border text-muted">
            <td className="py-1">{r.label}</td>
            <td className="py-1">{r.description}</td>
            <td className="py-1 text-right">{r.markup === null ? 'Mileage rate' : `${r.markup}% markup`}</td>
            <td className="num py-1 text-right">{formatMoney(r.amount, { symbol: true })}</td>
            <td className="w-20 py-1 text-right">
              <button type="button" className="text-primary hover:underline" onClick={() => onRemove(r.id)}>
                Remove
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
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
