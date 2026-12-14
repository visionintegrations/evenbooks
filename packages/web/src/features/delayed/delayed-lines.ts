/** Delayed charges and credits: line maths and how picked ones show on an invoice (B3). */
import type { DelayedTxn, DelayedType } from '@/data/sales-docs';
import { lineAmount, roundHalfAway, type Cents } from '@/lib/money';

/** One delayed line's amount in cents (qty x rate, half away from zero, like the engine). */
export function delayedLineCents(qty: number, rate: number): Cents {
  return lineAmount(qty, roundHalfAway(rate * 100 * 10000) / 10000);
}

/** On an invoice a charge adds and a credit subtracts. */
export const signedTotal = (t: Pick<DelayedTxn, 'type' | 'total'>): Cents =>
  t.type === 'credit' ? -t.total : t.total;

/** Total effect on the invoice of the picked delayed charges/credits. */
export function pickedTotal(picked: Pick<DelayedTxn, 'type' | 'total'>[]): Cents {
  return picked.reduce((s, t) => s + signedTotal(t), 0);
}

/** Read-only invoice rows for picked delayed transactions (credits negative). Not sent as entries. */
export function pickedRows(
  picked: DelayedTxn[],
): { key: string; label: string; description: string; amount: Cents }[] {
  return picked.flatMap((t) =>
    t.lines.map((l, i) => ({
      key: `${t.id}-${i}`,
      label: `${typeLabel(t.type)}${t.number ? ` ${t.number}` : ''}`,
      description: l.description,
      amount: t.type === 'credit' ? -l.amount : l.amount,
    })),
  );
}

export const typeLabel = (t: DelayedType) => (t === 'credit' ? 'Delayed credit' : 'Delayed charge');

/** Credits can't take the invoice below zero (the engine refuses it too). */
export function creditsExceed(invoiceTotal: Cents, picked: Pick<DelayedTxn, 'type' | 'total'>[]): boolean {
  return invoiceTotal + pickedTotal(picked) < 0;
}
