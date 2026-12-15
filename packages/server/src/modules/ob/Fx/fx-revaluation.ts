import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { AccountNormal } from '@/interfaces/Account';
import {
  Cents,
  RATE_SCALE,
  centsToNumber,
  divRound,
  homeCents,
  rateScaled,
  toCents,
  toScaled,
  toUnits,
} from './fx-money';
import { settlementReliefCents } from './fx-settlement';

/**
 * Evenbooks M8-FX R8: unrealized gain or loss (revaluation) of open foreign
 * balances at a date. Pure maths; the service loads the rows. All amounts are
 * exact cents (BigInt). Balances are debit-positive: an open invoice is
 * positive, an open bill negative. See the design note, slice 1b.
 */
export const REVALUATION_TYPE = 'ObFxRevaluation';
export const REVALUATION_REVERSAL_TYPE = 'ObFxRevaluationReversal';
export const REVALUATION_TYPES = [
  REVALUATION_TYPE,
  REVALUATION_REVERSAL_TYPE,
] as const;

export type RevaluationItemKind =
  | 'invoice'
  | 'bill'
  | 'credit_note'
  | 'vendor_credit'
  | 'account';

export interface RevaluationItem {
  kind: RevaluationItemKind;
  /** Document id, or the account id for a foreign bank/card account. */
  id: number;
  number?: string | null;
  contactId?: number | null;
  /** Control account the adjustment posts to (A/R, A/P, bank, card). */
  accountId: number;
  accountNormal: string;
  currencyCode: string;
  /** Foreign open balance, debit-positive cents. */
  foreignOpen: Cents;
  /** Home balance from the item's own postings, debit-positive cents. */
  bookedHome: Cents;
  /**
   * Set when the exact foreign balance can't be computed (foreign bank/card
   * accounts): the item is listed with this reason and never revalued.
   */
  notRevalued?: string | null;
}

export interface RevaluationLine extends RevaluationItem {
  rate: string;
  revaluedHome: Cents;
  /** revaluedHome - bookedHome: + = gain, - = loss. */
  adjustment: Cents;
}

const sum = (values: Cents[]) => values.reduce((s, v) => s + v, 0n);

export interface DocumentFacts {
  id: number;
  number?: string | null;
  contactId?: number | null;
  accountId: number;
  accountNormal: string;
  currencyCode: string;
  total: unknown;
  rate: unknown;
  /**
   * Every payment on the document, in posting order (date, then id). A plain
   * amount or `{ amount, counted: false }` for a payment dated after D (it
   * still decides which payment is final, as posted).
   */
  payments?: Array<unknown | DatedAmount>;
  /** Credits applied to the document, each at its own rate (counted: false = after D). */
  credits?: Array<{ amount: unknown; rate: unknown; counted?: boolean }>;
  /** Invoice write-off at the document rate. */
  writtenOff?: unknown;
  /** False when the write-off is dated after D. */
  writtenOffCounted?: boolean;
}

export interface DatedAmount {
  amount: unknown;
  counted?: boolean;
}

const asDated = (p: unknown): { amount: unknown; counted: boolean } =>
  p !== null && typeof p === 'object' && 'amount' in (p as any)
    ? {
        amount: (p as DatedAmount).amount,
        counted: (p as DatedAmount).counted !== false,
      }
    : { amount: p, counted: true };

/**
 * An invoice (side +1) or bill (side -1) as of D: foreign open = total -
 * payments - credits - write-off counted at D; booked home = round(total x r)
 * - the relief each counted payment actually posted - each counted credit at
 * its own rate - the counted write-off at r. The relief follows R3 from the
 * full current set: every payment takes round(amount x r) except the last
 * one, which takes the remaining home balance when the document is settled.
 */
export const documentItem = (
  kind: 'invoice' | 'bill',
  doc: DocumentFacts,
): RevaluationItem => {
  const side = kind === 'invoice' ? 1n : -1n;
  const payments = (doc.payments ?? []).map(asDated);
  const credits = (doc.credits ?? []).map((c) => ({
    ...c,
    counted: c.counted !== false,
  }));
  const writtenOff = doc.writtenOff ?? 0;
  const writtenOffCounted = doc.writtenOffCounted !== false;
  const allCredits = [
    ...credits.map((c) => ({ amount: Number(c.amount), rate: Number(c.rate) })),
    ...(toCents(writtenOff) > 0n
      ? [{ amount: Number(writtenOff), rate: Number(doc.rate) }]
      : []),
  ];
  const reliefs = payments.map((p, i) =>
    i === payments.length - 1
      ? settlementReliefCents({
          paymentAmount: Number(p.amount),
          docTotal: Number(doc.total),
          docRate: Number(doc.rate),
          otherPaidAmounts: payments.slice(0, -1).map((o) => Number(o.amount)),
          otherCredits: allCredits,
        })
      : homeCents(p.amount, doc.rate),
  );
  const countedPayments = payments.filter((p) => p.counted);
  const countedCredits = credits.filter((c) => c.counted);
  const countedWriteOff = writtenOffCounted ? writtenOff : 0;
  const foreign =
    toCents(doc.total) -
    sum(countedPayments.map((p) => toCents(p.amount))) -
    sum(countedCredits.map((c) => toCents(c.amount))) -
    toCents(countedWriteOff);
  const home =
    homeCents(doc.total, doc.rate) -
    sum(reliefs.filter((_, i) => payments[i].counted)) -
    sum(countedCredits.map((c) => homeCents(c.amount, c.rate))) -
    homeCents(countedWriteOff, doc.rate);
  return {
    kind,
    id: doc.id,
    number: doc.number ?? null,
    contactId: doc.contactId ?? null,
    accountId: doc.accountId,
    accountNormal: doc.accountNormal,
    currencyCode: doc.currencyCode,
    foreignOpen: side * foreign,
    bookedHome: side * home,
  };
};

export interface CreditFacts {
  id: number;
  number?: string | null;
  contactId?: number | null;
  accountId: number;
  accountNormal: string;
  currencyCode: string;
  total: unknown;
  rate: unknown;
  /** Applications to documents dated on or before the date (foreign). */
  applied?: unknown[];
  /** Refunds dated on or before the date (foreign). */
  refunds?: unknown[];
}

/**
 * A credit note (side -1, it credits A/R) or vendor credit (side +1, it debits
 * A/P). Applications and refunds take their share off at the credit's rate.
 */
export const creditItem = (
  kind: 'credit_note' | 'vendor_credit',
  credit: CreditFacts,
): RevaluationItem => {
  const side = kind === 'credit_note' ? -1n : 1n;
  const used = [...(credit.applied ?? []), ...(credit.refunds ?? [])];
  const foreign = toCents(credit.total) - sum(used.map(toCents));
  const home =
    homeCents(credit.total, credit.rate) -
    sum(used.map((u) => homeCents(u, credit.rate)));
  return {
    kind,
    id: credit.id,
    number: credit.number ?? null,
    contactId: credit.contactId ?? null,
    accountId: credit.accountId,
    accountNormal: credit.accountNormal,
    currencyCode: credit.currencyCode,
    foreignOpen: side * foreign,
    bookedHome: side * home,
  };
};

/** Foreign cents of one stored ledger row: round((debit - credit) / rate, 2), exact. */
export const rowForeignCents = (row: {
  debit: unknown;
  credit: unknown;
  rate: unknown;
}): Cents => {
  const home = toScaled(row.debit ?? 0, 6) - toScaled(row.credit ?? 0, 6);
  return divRound(
    home * 10n ** BigInt(RATE_SCALE),
    rateScaled(row.rate) * 10n ** 4n,
  );
};

export interface AccountRow {
  debit: unknown;
  credit: unknown;
  rate: unknown;
  /** The row's own currency code (must be the account's). */
  currencyCode?: string | null;
  /** Foreign amount of the source document's single row on this account, when known. */
  sourceAmount?: unknown;
  /**
   * The source amount is the row's exact foreign amount even though the home
   * amount is not amount x rate (a foreign bank deposit: items at their own
   * rates, stored with the deposit rate).
   */
  sourceExact?: boolean;
}

const RATE_ONE = rateScaled(1);

/**
 * Exact foreign cents of one row, or the reason it can't be known exactly.
 * The source document's amount wins when it converts to the stored home
 * amount; else home / rate, only at a rate >= 1 (each home cent then maps to
 * one foreign cent) and only when it converts back to the stored home.
 */
export const exactRowForeign = (
  row: AccountRow,
  accountCurrency: string,
): { cents: Cents } | { reason: string } => {
  if (row.currencyCode !== accountCurrency) {
    return {
      reason: `a ledger row is in ${row.currencyCode ?? 'no currency'}, not ${accountCurrency}`,
    };
  }
  const homeMilli = toUnits(row.debit ?? 0, 3) - toUnits(row.credit ?? 0, 3);
  const sign = homeMilli < 0n ? -1n : 1n;
  const absMilli = homeMilli < 0n ? -homeMilli : homeMilli;
  const source = row.sourceAmount;
  if (source !== undefined && source !== null && source !== '') {
    const f = toCents(source);
    const absF = f < 0n ? -f : f;
    if (row.sourceExact && absMilli !== 0n) {
      return { cents: sign * absF };
    }
    if (homeCents(centsToNumberString(absF), row.rate) * 10n === absMilli) {
      return { cents: sign * absF };
    }
  }
  if (rateScaled(row.rate) < RATE_ONE) {
    return {
      reason: `a ledger row at rate ${row.rate} (below 1) has no source amount that converts to it`,
    };
  }
  const derived = rowForeignCents(row);
  const absD = derived < 0n ? -derived : derived;
  if (homeCents(centsToNumberString(absD), row.rate) * 10n !== absMilli) {
    return {
      reason: `a ledger row's home amount is not one foreign amount at rate ${row.rate}`,
    };
  }
  return { cents: derived };
};

/**
 * A foreign bank, cash or credit card account from its ledger rows
 * (revaluation rows excluded). Booked home is summed in thousandths. When
 * any row's foreign amount can't be known exactly the account is returned
 * with `notRevalued` (reason) and is never revalued.
 */
export const accountItem = (account: {
  id: number;
  name?: string | null;
  accountNormal: string;
  currencyCode: string;
  rows: AccountRow[];
}): RevaluationItem => {
  const bookedMilli = sum(
    account.rows.map(
      (r) => toUnits(r.debit ?? 0, 3) - toUnits(r.credit ?? 0, 3),
    ),
  );
  let foreign = 0n;
  let reason: string | null = null;
  for (const row of account.rows) {
    const r = exactRowForeign(row, account.currencyCode);
    if ('reason' in r) {
      reason = r.reason;
      break;
    }
    foreign += r.cents;
  }
  if (!reason && bookedMilli % 10n !== 0n) {
    reason = 'the booked home balance has fractions of a cent';
  }
  return {
    kind: 'account',
    id: account.id,
    number: account.name ?? null,
    contactId: null,
    accountId: account.id,
    accountNormal: account.accountNormal,
    currencyCode: account.currencyCode,
    foreignOpen: reason ? 0n : foreign,
    bookedHome: reason ? 0n : bookedMilli / 10n,
    notRevalued: reason
      ? `Not revalued: the balance can't be computed exactly (${reason}).`
      : null,
  };
};

export const REVALUATION_RATE_MISSING = 'REVALUATION_RATE_MISSING';

/** Revalues each item at its currency's rate: target = round(foreign open x rate). */
export const revalueItems = (
  items: RevaluationItem[],
  rates: Record<string, string>,
): RevaluationLine[] =>
  items
    .filter((i) => !i.notRevalued)
    .filter((i) => i.foreignOpen !== 0n || i.bookedHome !== 0n)
    .map((item) => {
      const rate = rates[item.currencyCode];
      if (!rate) {
        throw new Error(
          `${REVALUATION_RATE_MISSING}: no rate for ${item.currencyCode}`,
        );
      }
      const revaluedHome = homeCents(
        centsToNumberString(item.foreignOpen),
        rate,
      );
      return {
        ...item,
        rate,
        revaluedHome,
        adjustment: revaluedHome - item.bookedHome,
      };
    });

/** Cents as an exact decimal string (keeps BigInt precision through homeCents). */
export const centsToNumberString = (cents: Cents): string => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

export const totalAdjustment = (lines: RevaluationLine[]): Cents =>
  sum(lines.map((l) => l.adjustment));

export interface RevaluationJournalOptions {
  runId: number;
  date: string;
  homeCurrency: string;
  gainLossAccountId: number;
  transactionType?: string;
  transactionNumber?: string;
  userId?: number | null;
}

const basisOf = (line: RevaluationLine): AccountingBasis | null =>
  line.kind === 'account' ? null : AccountingBasis.Accrual;

/**
 * The revaluation journal at D: per line with an adjustment, the control
 * account Dr (gain side) or Cr; Exchange Gain or Loss takes the net per basis
 * group (accrual for A/R and A/P, general for bank and card accounts), so the
 * accrual and cash views each balance. Home currency, rate 1, exact cents.
 */
export const buildRevaluationEntries = (
  lines: RevaluationLine[],
  opts: RevaluationJournalOptions,
): ILedgerEntry[] => {
  const common = {
    currencyCode: opts.homeCurrency,
    exchangeRate: 1,
    date: opts.date,
    transactionType: opts.transactionType ?? REVALUATION_TYPE,
    transactionId: opts.runId,
    transactionNumber: opts.transactionNumber,
    referenceNumber: opts.transactionNumber,
    userId: opts.userId ?? undefined,
  };
  const entries: ILedgerEntry[] = [];
  const groups = new Map<AccountingBasis | null, Cents>();
  for (const line of lines) {
    if (line.adjustment === 0n) continue;
    const abs = line.adjustment < 0n ? -line.adjustment : line.adjustment;
    const basis = basisOf(line);
    entries.push({
      ...common,
      debit: line.adjustment > 0n ? centsToNumber(abs) : 0,
      credit: line.adjustment < 0n ? centsToNumber(abs) : 0,
      accountId: line.accountId,
      accountNormal: line.accountNormal,
      contactId: line.contactId ?? undefined,
      note: `Revaluation ${line.kind} ${line.number ?? line.id} at ${line.rate}`,
      basis,
      index: entries.length + 1,
    } as ILedgerEntry);
    groups.set(basis, (groups.get(basis) ?? 0n) + line.adjustment);
  }
  for (const [basis, net] of groups) {
    if (net === 0n) continue;
    const abs = net < 0n ? -net : net;
    entries.push({
      ...common,
      debit: net < 0n ? centsToNumber(abs) : 0,
      credit: net > 0n ? centsToNumber(abs) : 0,
      accountId: opts.gainLossAccountId,
      accountNormal: AccountNormal.DEBIT,
      note: 'Unrealized exchange gain or loss',
      basis,
      index: entries.length + 1,
    } as ILedgerEntry);
  }
  return entries;
};

/** The exact reverse of a revaluation journal, dated D+1, with its own ledger type. */
export const reverseRevaluationEntries = (
  entries: ILedgerEntry[],
  date: string,
  transactionType = REVALUATION_REVERSAL_TYPE,
): ILedgerEntry[] =>
  entries.map((e) => ({
    ...e,
    date,
    transactionType,
    debit: e.credit,
    credit: e.debit,
  }));

/** Σdebit - Σcredit in cents, per basis view (accrual = general + accrual, cash = general + cash). */
export const ledgerImbalance = (
  entries: ILedgerEntry[],
): { accrual: Cents; cash: Cents } => {
  const net = (filter: (e: ILedgerEntry) => boolean) =>
    sum(
      entries.filter(filter).map((e) => toCents(e.debit) - toCents(e.credit)),
    );
  return {
    accrual: net((e) => e.basis !== AccountingBasis.Cash),
    cash: net((e) => e.basis !== AccountingBasis.Accrual),
  };
};

/** Items left out of a run because their balance can't be computed exactly. */
export const serializeNotRevalued = (items: RevaluationItem[]) =>
  items
    .filter((i) => i.notRevalued)
    .map((i) => ({
      kind: i.kind,
      id: i.id,
      number: i.number ?? null,
      accountId: i.accountId,
      currencyCode: i.currencyCode,
      reason: i.notRevalued,
    }));

/** JSON-friendly line for the API and the stored snapshot. */
export const serializeLine = (line: RevaluationLine) => ({
  kind: line.kind,
  id: line.id,
  number: line.number ?? null,
  contactId: line.contactId ?? null,
  accountId: line.accountId,
  currencyCode: line.currencyCode,
  foreignOpen: centsToNumber(line.foreignOpen),
  bookedHome: centsToNumber(line.bookedHome),
  rate: line.rate,
  revaluedHome: centsToNumber(line.revaluedHome),
  gainLoss: centsToNumber(line.adjustment),
});
