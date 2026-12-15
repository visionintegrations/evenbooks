/**
 * M8-FX slice 4: the list columns for foreign rows (rules in `txn-fx.ts`). Only added when `showFx` is true, so
 * home-only companies keep their columns exactly as before.
 */
import type { ColumnDef } from '@tanstack/react-table';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Money } from '@/components/ui/misc';
import { fxQ } from '@/data/fx-queries';
import type { FxSettings } from '@/data/types';
import { formatMoney, type Cents } from '@/lib/money';
import type { TxnRow } from './transaction-filters';
import { currencyByContact, showFx, withFx } from './txn-fx';

/** Rows with foreign amounts, the settings and whether the list shows the extra column. */
export function useTxnFx(
  rows: TxnRow[],
  contacts: readonly { id: string; currency?: string | null }[] | undefined,
) {
  const settings = useQuery(fxQ.settings());
  const fx = settings.data;
  return useMemo(() => {
    const out = withFx(rows, fx, currencyByContact(contacts));
    return { rows: out, fx, show: showFx(out, fx) };
  }, [rows, fx, contacts]);
}

/** "Amount (USD)" when the list also shows foreign amounts, else the plain label. */
export const homeHeader = (label: string, fx: FxSettings | null | undefined, show: boolean) =>
  show && fx?.baseCurrency ? `${label} (${fx.baseCurrency})` : label;

/** A home-currency figure; "—" with an explanation when a foreign row has no stored rate. */
export function HomeMoney({ cents }: { cents: Cents | null }) {
  if (cents === null)
    return (
      <span className="text-muted" title="No exchange rate was sent for this transaction">
        —
      </span>
    );
  return <Money>{formatMoney(cents, { symbol: true })}</Money>;
}

/** The "Foreign amount" column: the document amount in its own currency; blank for home rows. */
export function foreignAmountColumn<T>(
  pick: (r: T) => { amount: Cents; currency: string } | null,
): ColumnDef<T, unknown> {
  return {
    id: 'foreignAmount',
    header: 'Foreign amount',
    accessorFn: (r) => pick(r)?.amount ?? null,
    meta: { align: 'right', width: '150px' },
    cell: ({ row: { original } }) => {
      const f = pick(original);
      return f ? <Money>{foreignText(f.amount, f.currency)}</Money> : null;
    },
  };
}

/** "1,000.00 EUR": the code, not a symbol, so CAD and USD can't be confused. */
export const foreignText = (cents: Cents, currency: string) => `${formatMoney(cents)} ${currency}`;

/** The foreign part of a sales or expense list row. */
export const txnForeign = (r: TxnRow) => (r.fx ? { amount: r.amount, currency: r.fx.currency } : null);
