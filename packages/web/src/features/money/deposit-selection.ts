/**
 * Bank deposit form rules (M8 P2, G1). Pure and in integer cents. The waiting list is a tick list like the
 * Receive payment allocation; "Add funds" rows stay strings while editing and are turned into inputs on save.
 */
import type { BankDepositInput, UndepositedItem } from '@/data/money/types';
import { cell, moneyCents } from '@/features/expenses/purchase-lines';

export interface FundsRow {
  key: string;
  receivedFromId: string;
  accountId: string;
  description: string;
  paymentMethod: string;
  referenceNo: string;
  amount: string;
}

let seq = 0;
export const newFundsRow = (): FundsRow => ({
  key: `f${++seq}`,
  receivedFromId: '',
  accountId: '',
  description: '',
  paymentMethod: '',
  referenceNo: '',
  amount: '',
});

export const fundsRowUsed = (r: FundsRow) =>
  Boolean(r.receivedFromId || r.accountId || r.description.trim() || r.referenceNo.trim() || r.amount.trim());

/** Sum of the ticked waiting items. */
export function selectedTotal(items: UndepositedItem[], selected: ReadonlySet<string>): number {
  return items.reduce((s, i) => (selected.has(i.key) ? s + i.amount : s), 0);
}

/** The header checkbox: all ticked, none, or some ("indeterminate"). */
export function selectAllState(
  items: UndepositedItem[],
  selected: ReadonlySet<string>,
): boolean | 'indeterminate' {
  const n = items.filter((i) => selected.has(i.key)).length;
  if (n === 0) return false;
  return n === items.length ? true : 'indeterminate';
}

/** Clicking the header checkbox: tick everything unless everything is already ticked. */
export function toggleAll(items: UndepositedItem[], selected: ReadonlySet<string>): Set<string> {
  return selectAllState(items, selected) === true ? new Set() : new Set(items.map((i) => i.key));
}

export interface DepositTotals {
  items: number;
  funds: number;
  cashBack: number;
  total: number;
}

export function depositTotals(
  items: UndepositedItem[],
  selected: ReadonlySet<string>,
  rows: FundsRow[],
  cashBackText: string,
): DepositTotals {
  const i = selectedTotal(items, selected);
  const f = rows.reduce((s, r) => s + moneyCents(r.amount), 0);
  const c = moneyCents(cashBackText);
  return { items: i, funds: f, cashBack: c, total: i + f - c };
}

export interface DepositDraft {
  depositAccountId: string;
  depositDate: string;
  items: UndepositedItem[];
  selected: ReadonlySet<string>;
  rows: FundsRow[];
  cashBackAccountId: string;
  cashBackAmount: string;
}

/** Field → message for what blocks saving; empty when the deposit can be saved. */
export function depositProblems(d: DepositDraft): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!d.depositAccountId) errs.depositAccountId = 'Choose the account the money goes into';
  if (!d.depositDate) errs.depositDate = 'Enter the deposit date';
  const used = d.rows.filter(fundsRowUsed);
  const lines: string[] = [];
  d.rows.forEach((r, i) => {
    if (!fundsRowUsed(r)) return;
    if (!r.accountId) lines.push(`Choose an account on line ${i + 1}`);
    if (!r.amount.trim() || cell(r.amount) === null) lines.push(`Enter an amount on line ${i + 1}`);
    else if (moneyCents(r.amount) === 0) lines.push(`Line ${i + 1}: the amount can’t be zero`);
  });
  if (lines.length) errs.lines = lines.join('. ');
  const cashBackText = d.cashBackAmount.trim();
  if (cashBackText) {
    const n = cell(cashBackText);
    if (n === null || n < 0) errs.cashBack = 'Enter a cash back amount of zero or more';
    else if (moneyCents(cashBackText) > 0 && !d.cashBackAccountId)
      errs.cashBack = 'Choose the account the cash back comes from';
  }
  const ticked = d.items.some((i) => d.selected.has(i.key));
  if (!ticked && used.length === 0) errs.items = 'Tick a payment or add funds to deposit';
  else if (!errs.lines && !errs.cashBack) {
    const t = depositTotals(d.items, d.selected, d.rows, d.cashBackAmount);
    if (t.total <= 0) errs.total = 'The deposit total must be more than zero';
  }
  if (d.depositDate) {
    const later = d.items.find((i) => d.selected.has(i.key) && i.date > d.depositDate);
    if (later) errs.depositDate = 'The deposit date can’t be before a payment in it';
  }
  return errs;
}

export function toDepositInput(
  d: DepositDraft & { referenceNo: string; memo: string; cashBackMemo: string },
): BankDepositInput {
  const cashBack = moneyCents(d.cashBackAmount);
  return {
    depositAccountId: d.depositAccountId,
    depositDate: d.depositDate,
    referenceNo: d.referenceNo.trim(),
    memo: d.memo.trim(),
    items: d.items.filter((i) => d.selected.has(i.key)).map((i) => ({ type: i.type, id: i.id })),
    lines: d.rows.filter(fundsRowUsed).map((r) => ({
      receivedFromId: r.receivedFromId || null,
      accountId: r.accountId,
      description: r.description.trim(),
      paymentMethod: r.paymentMethod,
      referenceNo: r.referenceNo.trim(),
      amount: moneyCents(r.amount),
    })),
    cashBackAccountId: cashBack > 0 && d.cashBackAccountId ? d.cashBackAccountId : null,
    cashBackAmount: cashBack > 0 ? cashBack : 0,
    cashBackMemo: cashBack > 0 ? d.cashBackMemo.trim() : '',
  };
}

/** Engine types an "Add funds" or cash back line may use: anything except A/R and A/P (the engine refuses them). */
export function fundsAccountAllowed(
  a: { id: string; accountType: string; active: boolean },
  depositAccountId: string,
  undepositedId: string | null,
): boolean {
  return (
    a.active &&
    a.id !== depositAccountId &&
    a.id !== undepositedId &&
    a.accountType !== 'accounts-receivable' &&
    a.accountType !== 'accounts-payable'
  );
}

/** Friendly name of an undeposited item type. */
export function itemTypeLabel(type: string): string {
  if (type === 'payment_received') return 'Payment';
  if (type === 'sale_receipt') return 'Sales receipt';
  if (type === 'customer_deposit') return 'Customer deposit';
  return 'Other';
}
