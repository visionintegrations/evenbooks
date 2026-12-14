/**
 * Progress invoicing dialog rules (B2). The engine is authoritative; this mirrors its rounding so the preview
 * and the client-side caps match: each line amount is round(base x p, 2), and an amount within 0.01 of the
 * line's remainder takes the exact remainder.
 */
import type { EstimateProgressLine, ProgressBody } from '@/data/sales-docs';
import { roundHalfAway, type Cents } from '@/lib/money';

export type ProgressMode = 'remaining' | 'percentage' | 'lines';

/** Snap to the remainder when within one cent of it, and never above it. */
function capToRemaining(amount: Cents, remaining: Cents): Cents {
  if (amount >= remaining - 1) return Math.max(remaining, 0);
  return Math.max(amount, 0);
}

/** Amount to invoice per line (cents) for a mode. `custom` holds the typed amounts for mode `lines`. */
export function progressAmounts(
  lines: EstimateProgressLine[],
  mode: ProgressMode,
  opts: { percentage?: number; custom?: Record<number, Cents | null> } = {},
): Record<number, Cents> {
  const out: Record<number, Cents> = {};
  for (const l of lines) {
    if (mode === 'remaining') out[l.index] = Math.max(l.remaining, 0);
    else if (mode === 'percentage') {
      const p = opts.percentage ?? 0;
      out[l.index] = p > 0 ? capToRemaining(roundHalfAway((l.amount * p) / 100), l.remaining) : 0;
    } else {
      const typed = opts.custom?.[l.index] ?? 0;
      out[l.index] = typed > 0 ? capToRemaining(typed, l.remaining) : 0;
    }
  }
  return out;
}

export const progressTotal = (amounts: Record<number, Cents>): Cents =>
  Object.values(amounts).reduce((s, a) => s + a, 0);

/** Lines whose typed amount was more than the remainder (the dialog says so next to them). */
export function overRemaining(lines: EstimateProgressLine[], custom: Record<number, Cents | null>): number[] {
  return lines.filter((l) => (custom[l.index] ?? 0) > l.remaining).map((l) => l.index);
}

/** Validation message, or null when the request can be sent. */
export function progressError(
  mode: ProgressMode,
  amounts: Record<number, Cents>,
  percentage?: number,
): string | null {
  if (mode === 'percentage' && !(percentage !== undefined && percentage > 0 && percentage <= 100))
    return 'Enter a percentage above 0 and up to 100.';
  if (progressTotal(amounts) <= 0) return 'There is nothing to invoice.';
  return null;
}

/** The request body for the mode. Mode `lines` sends only lines with an amount. */
export function progressBody(
  mode: ProgressMode,
  amounts: Record<number, Cents>,
  percentage?: number,
): ProgressBody {
  if (mode === 'remaining') return { mode: 'remaining' };
  if (mode === 'percentage') return { mode: 'percentage', percentage: percentage ?? 0 };
  return {
    mode: 'lines',
    lines: Object.entries(amounts)
      .filter(([, a]) => a > 0)
      .map(([i, a]) => ({ estimateEntryIndex: Number(i), amount: a })),
  };
}
