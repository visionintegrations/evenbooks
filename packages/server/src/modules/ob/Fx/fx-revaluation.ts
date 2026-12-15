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
} from './fx-money';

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
  /** Payments dated on or before the revaluation date (foreign). */
  payments?: unknown[];
  /** Credits applied to the document, each at its own rate. */
  credits?: Array<{ amount: unknown; rate: unknown }>;
  /** Invoice write-off at the document rate (on or before the date). */
  writtenOff?: unknown;
}

/**
 * An invoice (side +1) or bill (side -1): foreign open = total - payments -
 * credits - write-off; booked home = round(total x r) - each payment at r -
 * each credit at its own rate - write-off at r (the reliefs a non-final
 * payment posts, R3).
 */
export const documentItem = (
  kind: 'invoice' | 'bill',
  doc: DocumentFacts,
): RevaluationItem => {
  const side = kind === 'invoice' ? 1n : -1n;
  const payments = doc.payments ?? [];
  const credits = doc.credits ?? [];
  const foreign =
    toCents(doc.total) -
    sum(payments.map(toCents)) -
    sum(credits.map((c) => toCents(c.amount))) -
    toCents(doc.writtenOff ?? 0);
  const home =
    homeCents(doc.total, doc.rate) -
    sum(payments.map((p) => homeCents(p, doc.rate))) -
    sum(credits.map((c) => homeCents(c.amount, c.rate))) -
    homeCents(doc.writtenOff ?? 0, doc.rate);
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

/** A foreign bank, cash or credit card account from its ledger rows (revaluation rows excluded). */
export const accountItem = (account: {
  id: number;
  name?: string | null;
  accountNormal: string;
  currencyCode: string;
  rows: Array<{ debit: unknown; credit: unknown; rate: unknown }>;
}): RevaluationItem => ({
  kind: 'account',
  id: account.id,
  number: account.name ?? null,
  contactId: null,
  accountId: account.id,
  accountNormal: account.accountNormal,
  currencyCode: account.currencyCode,
  foreignOpen: sum(account.rows.map(rowForeignCents)),
  bookedHome: sum(
    account.rows.map((r) => toCents(r.debit ?? 0) - toCents(r.credit ?? 0)),
  ),
});

export const REVALUATION_RATE_MISSING = 'REVALUATION_RATE_MISSING';

/** Revalues each item at its currency's rate: target = round(foreign open x rate). */
export const revalueItems = (
  items: RevaluationItem[],
  rates: Record<string, string>,
): RevaluationLine[] =>
  items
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
