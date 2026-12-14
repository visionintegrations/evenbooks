import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks P4b (D5): pure checks for applying credits together with a payment. Amounts are
 * compared in mills (integer thousandths) so sums never drift.
 */
export const CREDIT_APPLICATION_INVALID = 'CREDIT_APPLICATION_INVALID';
export const CREDIT_EXCEEDS_REMAINING = 'CREDIT_EXCEEDS_REMAINING';
export const INVOICE_EXCEEDS_DUE = 'INVOICE_EXCEEDS_DUE';
export const BILL_EXCEEDS_DUE = 'BILL_EXCEEDS_DUE';

export const toMilli = (v: unknown): number =>
  Math.round((Number(v) || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;

export interface TargetEntry {
  /** Invoice id (A/R) or bill id (A/P). */
  targetId: number;
  amount: number;
}

export interface CreditGroup {
  /** Credit note, unapplied payment or vendor credit id. */
  sourceId: number;
  entries: TargetEntry[];
}

export const invalid = (message: string, payload?: unknown) =>
  new ServiceError(CREDIT_APPLICATION_INVALID, message, payload);

/**
 * Before any lock: one group per credit (the client merges duplicates), at least one entry each,
 * every amount above zero, and no invoice or bill twice inside one credit.
 */
export function validateGroups(kind: string, groups: CreditGroup[]): void {
  const seen = new Set<number>();
  for (const group of groups) {
    if (seen.has(group.sourceId)) {
      throw invalid(`The same ${kind} is listed twice. Merge its entries.`, {
        [`${kind.replace(/ /g, '_')}_id`]: group.sourceId,
      });
    }
    seen.add(group.sourceId);
    if (!group.entries?.length) {
      throw invalid(`The ${kind} has no entries.`, { id: group.sourceId });
    }
    const targets = new Set<number>();
    for (const entry of group.entries) {
      if (!(toMilli(entry.amount) > 0)) {
        throw invalid('Every amount must be above zero.', {
          id: group.sourceId,
          target_id: entry.targetId,
        });
      }
      if (targets.has(entry.targetId)) {
        throw invalid(`The ${kind} lists the same document twice.`, {
          id: group.sourceId,
          target_id: entry.targetId,
        });
      }
      targets.add(entry.targetId);
    }
  }
}

/** Sums every entry per target (invoice or bill), in mills, across all groups. */
export function sumPerTarget(groups: CreditGroup[]): Map<number, number> {
  const sums = new Map<number, number>();
  for (const group of groups) {
    for (const entry of group.entries) {
      sums.set(
        entry.targetId,
        (sums.get(entry.targetId) ?? 0) + toMilli(entry.amount),
      );
    }
  }
  return sums;
}

/** Sorted unique ids: rows are always locked in ascending id order to avoid deadlocks. */
export const ascendingIds = (ids: number[]): number[] =>
  [...new Set(ids.map(Number))].sort((a, b) => a - b);

/**
 * The summed entries on each invoice or bill must not exceed its locked due amount (two credits
 * of 60 on an invoice due 100 each fit alone, together they do not).
 */
export function assertWithinDue(
  sums: Map<number, number>,
  dueMilliById: Map<number, number>,
  errorType: typeof INVOICE_EXCEEDS_DUE | typeof BILL_EXCEEDS_DUE,
): void {
  for (const [id, sum] of sums) {
    const due = dueMilliById.get(id) ?? 0;
    if (sum > due) {
      throw new ServiceError(
        errorType,
        errorType === INVOICE_EXCEEDS_DUE
          ? 'The amounts applied to an invoice are more than it has due.'
          : 'The amounts applied to a bill are more than it has due.',
        { id, due: fromMilli(due), applied: fromMilli(sum) },
        HttpStatus.CONFLICT,
      );
    }
  }
}

/** A credit's entries together must not exceed its locked remaining credit. */
export function assertWithinRemaining(
  group: CreditGroup,
  remainingMilli: number,
): void {
  const used = group.entries.reduce((a, e) => a + toMilli(e.amount), 0);
  if (used > remainingMilli) {
    throw new ServiceError(
      CREDIT_EXCEEDS_REMAINING,
      'The amount used is more than the credit has remaining.',
      {
        id: group.sourceId,
        remaining: fromMilli(Math.max(remainingMilli, 0)),
        used: fromMilli(used),
      },
      HttpStatus.CONFLICT,
    );
  }
}
