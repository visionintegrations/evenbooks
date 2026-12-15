import { ServiceError } from '@/modules/Items/ServiceError';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { toMilli } from '../Reports/money';
import { Cents, centsToNumber, isHomeRate, toCents } from './fx-money';

/**
 * Evenbooks M8-FX R1/R2: every posted transaction balances in home currency.
 *
 * Called by LedgerStorageService.commit before anything is written.
 * - Foreign transactions (any entry with a rate other than 1) are rounded to
 *   cents per entry. The largest entry is the control line (A/R, A/P, bank)
 *   and keeps round(total x rate); a rounding residual of at most half a cent
 *   per line goes to the next largest line, never to the control line.
 * - Every transaction (type + id) must then balance to 0.001 in both the
 *   accrual view (general + accrual entries) and the cash view (general +
 *   cash entries), as stored at 3 decimals. Otherwise LEDGER_UNBALANCED.
 */
export const LEDGER_UNBALANCED = 'LEDGER_UNBALANCED';

const TOLERANCE_MILLI = 1n;

const groupBy = <T>(items: T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
};

const isBlank = (e: ILedgerEntry) => !e.debit && !e.credit;
const absCents = (e: ILedgerEntry): Cents => {
  const v = toCents(e.debit) - toCents(e.credit);
  return v < 0n ? -v : v;
};

/** Rounds one basis subgroup of a foreign transaction to cents and places the residual. */
const roundForeignSubgroup = (entries: ILedgerEntry[]) => {
  const live = entries.filter((e) => !isBlank(e));
  for (const e of live) {
    e.debit = centsToNumber(toCents(e.debit));
    e.credit = centsToNumber(toCents(e.credit));
  }
  const diff = live.reduce(
    (s, e) => s + toCents(e.debit) - toCents(e.credit),
    0n,
  );
  if (diff === 0n || live.length < 3) return;
  const maxResidual = BigInt(Math.ceil(live.length / 2));
  if ((diff < 0n ? -diff : diff) > maxResidual) return; // left for the balance check

  const byAmount = [...live].sort((a, b) => {
    const d = absCents(b) - absCents(a);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });
  const target = byAmount[1];
  if (toCents(target.credit) > 0n) {
    target.credit = centsToNumber(toCents(target.credit) + diff);
  } else {
    target.debit = centsToNumber(toCents(target.debit) - diff);
  }
};

const viewNet = (entries: ILedgerEntry[], basis: AccountingBasis) =>
  entries
    .filter((e) => !e.basis || e.basis === basis)
    .reduce((s, e) => s + toMilli(e.debit) - toMilli(e.credit), 0n);

/** Normalizes the entries in place, then throws LEDGER_UNBALANCED if any transaction is out of balance. */
export const normalizeLedgerEntries = (entries: ILedgerEntry[]): void => {
  const transactions = groupBy(
    entries,
    (e) => `${e.transactionType ?? ''}:${e.transactionId ?? ''}`,
  );
  for (const [key, group] of transactions) {
    const foreign = group.some((e) => !isHomeRate(e.exchangeRate));
    if (foreign) {
      for (const subgroup of groupBy(group, (e) =>
        String(e.basis ?? ''),
      ).values()) {
        roundForeignSubgroup(subgroup);
      }
    }
    for (const basis of [AccountingBasis.Accrual, AccountingBasis.Cash]) {
      const net = viewNet(group, basis);
      if ((net < 0n ? -net : net) > TOLERANCE_MILLI) {
        throw new ServiceError(
          LEDGER_UNBALANCED,
          'The transaction does not balance: total debits and credits differ.',
          { transaction: key, basis, differenceMilli: net.toString() },
        );
      }
    }
  }
};
