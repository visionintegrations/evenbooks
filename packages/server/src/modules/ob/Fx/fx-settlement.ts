import { defaultTo } from 'lodash';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountNormal } from '@/interfaces/Account';
import {
  Cents,
  centsToNumber,
  homeCents,
  homeCentsAllocation,
  isHomeRate,
  toCents,
} from './fx-money';

/**
 * Evenbooks M8-FX R3/R4: exact settlement of foreign invoices and bills.
 *
 * The home value a payment takes off the document's A/R or A/P (its
 * "relief") is round(amount x document rate), except for the payment that
 * completes the document: it takes the remaining home balance, so a fully
 * paid document leaves exactly 0.00 home. Gain/loss = home value of the
 * applied payment - relief.
 */
export interface FxSettlementLine {
  /** Foreign amount of this payment applied to the document. */
  paymentAmount: number;
  /** Document total (foreign). */
  docTotal: number;
  docRate: number;
  /**
   * Foreign amounts applied to the same document by the other payments.
   * Unknown (undefined) means the final-payment rule is not applied.
   */
  otherPaidAmounts?: number[];
  /**
   * Credits applied to the document (credit notes / vendor credits at their
   * own rate, write-offs at the document rate). They count toward what is
   * settled and took their own home value off the A/R or A/P.
   */
  otherCredits?: FxCredit[];
}

export interface FxCredit {
  amount: number;
  rate: number;
}

/**
 * A payment entry carrying what else settles its document (set by
 * attachOtherDocPayments). obOtherPaidAmounts is left undefined when a later
 * payment exists, so only the last payment applies the final-payment rule.
 */
export interface WithOtherPaid {
  obOtherPaidAmounts?: number[];
  obOtherCredits?: FxCredit[];
}

export const settlementReliefCents = (line: FxSettlementLine): Cents => {
  const plain = homeCents(line.paymentAmount, line.docRate);
  if (!line.otherPaidAmounts) return plain;
  const othersForeign = line.otherPaidAmounts.reduce(
    (s, a) => s + toCents(a),
    0n,
  );
  const credits = line.otherCredits ?? [];
  const creditsForeign = credits.reduce((s, c) => s + toCents(c.amount), 0n);
  const paid = othersForeign + creditsForeign + toCents(line.paymentAmount);
  if (paid < toCents(line.docTotal)) return plain;
  const othersHome = line.otherPaidAmounts.reduce(
    (s, a) => s + homeCents(a, line.docRate),
    0n,
  );
  const creditsHome = credits.reduce(
    (s, c) => s + homeCents(c.amount, c.rate),
    0n,
  );
  return homeCents(line.docTotal, line.docRate) - othersHome - creditsHome;
};

const isForeignSettlement = (paymentRate: number, lines: FxSettlementLine[]) =>
  !isHomeRate(paymentRate) || lines.some((l) => !isHomeRate(l.docRate));

/**
 * Gain (+) or loss (-) of a customer payment, in home cents. For a vendor
 * payment the sign is reversed by the caller. The unapplied part of the
 * payment stays at the payment rate and is not a gain or loss.
 */
export const fxPaymentGainLossCents = (
  paymentAmount: number,
  paymentRate: number,
  lines: FxSettlementLine[],
): Cents => {
  if (!isForeignSettlement(paymentRate, lines)) return 0n;
  const applied = lines.reduce((s, l) => s + toCents(l.paymentAmount), 0n);
  const unappliedHome = homeCents(
    centsToNumber(toCents(paymentAmount) - applied),
    paymentRate,
  );
  const appliedHome = homeCents(paymentAmount, paymentRate) - unappliedHome;
  const relief = lines.reduce((s, l) => s + settlementReliefCents(l), 0n);
  return appliedHome - relief;
};

/** Gain/loss of a customer payment as a JS number, for the upstream accrual GL. */
export const receivedGainLoss = (payment: {
  amount: number;
  exchangeRate: number;
  entries?: Array<
    {
      paymentAmount: number;
      invoice?: { total: number; exchangeRate: number };
    } & WithOtherPaid
  >;
}): number =>
  centsToNumber(
    fxPaymentGainLossCents(
      payment.amount,
      defaultTo(payment.exchangeRate, 1),
      (payment.entries ?? []).map((e) => ({
        paymentAmount: e.paymentAmount,
        docTotal: e.invoice?.total ?? 0,
        docRate: defaultTo(e.invoice?.exchangeRate, 1),
        otherPaidAmounts: e.obOtherPaidAmounts,
        otherCredits: e.obOtherCredits,
      })),
    ),
  );

/** Gain (+) or loss (-) of a vendor payment, for the upstream accrual GL. */
export const paidGainLoss = (payment: {
  amount: number;
  exchangeRate: number;
  entries?: Array<
    {
      paymentAmount: number;
      bill?: { total: number; exchangeRate: number };
    } & WithOtherPaid
  >;
}): number =>
  -centsToNumber(
    fxPaymentGainLossCents(
      payment.amount,
      defaultTo(payment.exchangeRate, 1),
      (payment.entries ?? []).map((e) => ({
        paymentAmount: e.paymentAmount,
        docTotal: e.bill?.total ?? 0,
        docRate: defaultTo(e.bill?.exchangeRate, 1),
        otherPaidAmounts: e.obOtherPaidAmounts,
        otherCredits: e.obOtherCredits,
      })),
    ),
  ) || 0;

/** True when a cash-basis payment entry needs the exact FX treatment. */
export const isForeignCashSettlement = (
  paymentRate: number,
  docRate: number,
): boolean => !isHomeRate(paymentRate) || !isHomeRate(docRate);

/**
 * The share of the document a payment entry settles, in foreign terms
 * (payment amount / document total). Used for foreign cash-basis entries so
 * income and expense are recognised at the document rate.
 */
export const foreignSettlementRatio = (
  paymentAmount: number,
  docTotal: number,
): number => (docTotal > 0 ? paymentAmount / docTotal : 0);

/**
 * R4: completes the cash-basis entries of one foreign payment entry.
 * `entries[0]` is the bank line (debit for a customer payment, credit for a
 * vendor payment); the rest are the document lines at the document rate.
 * The bank line becomes round(amount x payment rate), the document lines are
 * rounded to cents and sum exactly to the relief, and the difference is
 * posted to Exchange Gain or Loss.
 */
export const balanceCashSettlementEntries = (
  entries: ILedgerEntry[],
  opts: {
    side: 'receive' | 'pay';
    line: FxSettlementLine;
    paymentRate: number;
    gainLossAccountId?: number;
  },
): ILedgerEntry[] => {
  if (entries.length === 0) return entries;
  const [bank, ...lines] = entries;
  const bankHome = homeCents(opts.line.paymentAmount, opts.paymentRate);
  const relief = settlementReliefCents(opts.line);
  // Document lines: positive = towards the relief side (credit on receive, debit on pay).
  const sign = opts.side === 'receive' ? 1n : -1n;
  const lineNet = (e: ILedgerEntry) =>
    sign * (toCents(e.credit) - toCents(e.debit));
  for (const e of lines) {
    e.debit = centsToNumber(toCents(e.debit));
    e.credit = centsToNumber(toCents(e.credit));
  }
  const residual = relief - lines.reduce((s, e) => s + lineNet(e), 0n);
  if (residual !== 0n && lines.length > 0) {
    const target = [...lines].sort((a, b) => {
      const d =
        (lineNet(b) < 0n ? -lineNet(b) : lineNet(b)) -
        (lineNet(a) < 0n ? -lineNet(a) : lineNet(a));
      return d > 0n ? 1 : d < 0n ? -1 : 0;
    })[0];
    const toward = opts.side === 'receive' ? 'credit' : 'debit';
    const away = opts.side === 'receive' ? 'debit' : 'credit';
    if (toCents(target[toward]) > 0n || toCents(target[away]) === 0n) {
      target[toward] = centsToNumber(toCents(target[toward]) + residual);
    } else {
      target[away] = centsToNumber(toCents(target[away]) - residual);
    }
  }
  if (opts.side === 'receive') bank.debit = centsToNumber(bankHome);
  else bank.credit = centsToNumber(bankHome);

  // Customer: received more home than relieved = gain (credit).
  // Vendor: paid more home than relieved = loss (debit).
  const gain = opts.side === 'receive' ? bankHome - relief : relief - bankHome;
  if (gain === 0n || !opts.gainLossAccountId) return [bank, ...lines];
  const abs = gain < 0n ? -gain : gain;
  return [
    bank,
    ...lines,
    {
      ...bank,
      debit: gain < 0n ? centsToNumber(abs) : 0,
      credit: gain > 0n ? centsToNumber(abs) : 0,
      accountId: opts.gainLossAccountId,
      contactId: undefined,
      accountNormal: AccountNormal.DEBIT,
      index: lines.length + 2,
    },
  ];
};

/**
 * Slice 3: the cash-basis bank rows of one foreign payment add up to its
 * accrual home amount, round(sum of entries x payment rate), which is also
 * what a bank deposit moves out of Undeposited Funds. Each entry's rows
 * (`groups[i]`, from balanceCashSettlementEntries: bank row first, then the
 * document lines, then an optional Exchange Gain or Loss row) get the entry's
 * largest-remainder share as the bank amount, and the gain/loss row is
 * recomputed so every group still balances. Home-rate payments are returned
 * as they are (their rows are already exact).
 */
export const allocateCashBankRows = (
  groups: ILedgerEntry[][],
  amounts: number[],
  opts: {
    side: 'receive' | 'pay';
    paymentRate: number;
    gainLossAccountId?: number;
  },
): ILedgerEntry[] => {
  const posted = groups
    .map((rows, i) => ({ rows, amount: amounts[i] }))
    .filter((g) => g.rows.length > 0);
  if (isHomeRate(opts.paymentRate) || posted.length < 2) return groups.flat();
  const shares = homeCentsAllocation(
    posted.map((g) => g.amount),
    opts.paymentRate,
  );
  const bankSide = opts.side === 'receive' ? 'debit' : 'credit';
  posted.forEach(({ rows }, i) => {
    const [bank] = rows;
    const delta = shares[i] - toCents(bank[bankSide]);
    if (delta === 0n) return;
    bank[bankSide] = centsToNumber(shares[i]);
    if (!opts.gainLossAccountId) return;
    // Customer: more home received = gain (credit). Vendor: more paid = loss (debit).
    const gainDelta = opts.side === 'receive' ? delta : -delta;
    const glIndex = rows.findIndex(
      (r, j) => j > 0 && r.accountId === opts.gainLossAccountId,
    );
    const current =
      glIndex > 0
        ? toCents(rows[glIndex].credit) - toCents(rows[glIndex].debit)
        : 0n;
    const gain = current + gainDelta;
    if (glIndex > 0) rows.splice(glIndex, 1);
    if (gain === 0n) return;
    const abs = gain < 0n ? -gain : gain;
    rows.push({
      ...bank,
      debit: gain < 0n ? centsToNumber(abs) : 0,
      credit: gain > 0n ? centsToNumber(abs) : 0,
      accountId: opts.gainLossAccountId,
      contactId: undefined,
      accountNormal: AccountNormal.DEBIT,
      index: rows.length + 1,
    });
  });
  return groups.flat();
};
