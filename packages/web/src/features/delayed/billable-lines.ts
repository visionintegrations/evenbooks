/**
 * M7-3b billable expenses on an invoice: markup maths and how picked charges show. Percents are integer
 * thousandths (10 % = 10000) and money is integer cents; the maths runs in BigInt, never in floats.
 */
import type { BillableCharge, PickedCharge } from '@/data/types';
import type { Cents } from '@/lib/money';

/** Highest markup the engine accepts (1000 %), in thousandths. */
export const MAX_MARKUP_MILLI = 1_000_000;

/** "12.5" → 12500; null when blank, negative, more than 3 decimals or above 1000 %. */
export function parsePercentMilli(text: string): number | null {
  const m = /^(\d*)(?:\.(\d{0,3}))?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const milli = Number(m[1] || '0') * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  return milli <= MAX_MARKUP_MILLI ? milli : null;
}

/** 12500 → "12.5". */
export function formatPercentMilli(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const frac = String(milli % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** A plain percent number (settings, engine) → thousandths. */
export const percentToMilli = (pct: number): number => Math.round(pct * 1000);

/** Markup in cents: cost × pct / 100, rounded half-up (away from zero) to the cent. */
export function markupCents(cost: Cents, markupMilli: number): Cents {
  const n = BigInt(Math.round(cost)) * BigInt(Math.round(markupMilli));
  const d = 100_000n;
  const neg = n < 0n;
  const abs = neg ? -n : n;
  let q = abs / d;
  if ((abs % d) * 2n >= d) q += 1n;
  return Number(neg ? -q : q);
}

/** Invoice amount of a charge: cost + markup. */
export const chargeAmountCents = (cost: Cents, markupMilli: number): Cents =>
  cost + markupCents(cost, markupMilli);

const SOURCE_LABEL: Record<BillableCharge['sourceType'], string> = {
  expense: 'Expense',
  bill: 'Bill',
  trip: 'Mileage',
  time: 'Time',
};

export function sourceLabel(c: Pick<BillableCharge, 'sourceType' | 'sourceNumber'>): string {
  const label = SOURCE_LABEL[c.sourceType] ?? c.sourceType;
  return c.sourceNumber ? `${label} ${c.sourceNumber}` : label;
}

export function pickedChargesTotal(picked: PickedCharge[]): Cents {
  return picked.reduce((s, p) => s + chargeAmountCents(p.charge.cost, p.markupMilli), 0);
}

/** Read-only invoice rows for picked charges. They are not sent as entries: the engine writes the lines. */
export function pickedChargeRows(
  picked: PickedCharge[],
): { id: string; label: string; description: string; markup: string | null; amount: Cents }[] {
  return picked.map((p) => ({
    id: p.charge.id,
    label: sourceLabel(p.charge),
    description: p.charge.description ?? '',
    // M7-3d-c: a trip has no markup (null); it bills at the mileage rate.
    markup: p.charge.sourceType === 'trip' ? null : formatPercentMilli(p.markupMilli),
    amount: chargeAmountCents(p.charge.cost, p.markupMilli),
  }));
}

/** The `billableCharges` field of an invoice save. */
export function toBillableChargeInputs(picked: PickedCharge[]): { id: string; markupPercent: number }[] {
  return picked.map((p) => ({
    id: p.charge.id,
    markupPercent: p.charge.sourceType === 'trip' ? 0 : Number(formatPercentMilli(p.markupMilli)),
  }));
}
