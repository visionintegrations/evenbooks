import { Logger } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { toMilli } from '../Reports/money';
import { currencyExponent } from '../Payments/Payments.money';
import { isHomeRate, toUnits, unitsToNumber } from './fx-money';

/**
 * Evenbooks M8-FX R1/R2: every posted transaction balances in home currency.
 *
 * Called by LedgerStorageService.commit before anything is written.
 * - Foreign transactions (any entry with a rate other than 1) are rounded per
 *   entry to the home currency's minor unit (3 decimals for 3-decimal
 *   currencies such as KWD, otherwise 2). The largest entry is the control
 *   line (A/R, A/P, bank) and keeps round(total x rate). The rounding residual
 *   (at most half a minor unit per line) goes to the largest other line that
 *   can take it without crossing zero; if no line can, LEDGER_ROUNDING_UNPLACEABLE.
 *   The transaction must then balance exactly in both views.
 * - Home-currency transactions are not rounded. Upstream builds their lines
 *   from float products that are stored at 3 decimals, so each stored entry
 *   can be off by up to half a milli; a gap of up to one milli per entry
 *   (n entries => n milli) is accepted, anything larger is refused.
 * - Both the accrual view (general + accrual entries) and the cash view
 *   (general + cash entries) are checked. Otherwise LEDGER_UNBALANCED.
 */
export const LEDGER_UNBALANCED = 'LEDGER_UNBALANCED';
export const LEDGER_ROUNDING_UNPLACEABLE = 'LEDGER_ROUNDING_UNPLACEABLE';
export const LEDGER_HOME_CURRENCY_UNRESOLVED =
  'LEDGER_HOME_CURRENCY_UNRESOLVED';

export interface LedgerGuardOptions {
  /** Home (base) currency code; sets the rounding scale of foreign transactions. */
  homeCurrency?: string | null;
  /** Tax payable account ids: lines on them are tax lines (R10). */
  taxAccountIds?: number[];
}

/**
 * Decimal places foreign transactions are rounded to in home currency: 3 for
 * 3-decimal currencies, else 2. Zero-decimal home currencies (JPY, KRW) also
 * round to 2: the settlement math (fx-settlement, homeCents) works in cents,
 * so a coarser ledger scale would leave a residual on a settled document.
 */
export const homeRoundingScale = (homeCurrency?: string | null): number =>
  homeCurrency && currencyExponent(homeCurrency) >= 3 ? 3 : 2;

/**
 * The home currency a commit with foreign entries is rounded in. Never
 * guessed: when the tenant (or its base currency) cannot be resolved, e.g. a
 * queue or cron job without the organization in context, the commit is
 * refused with LEDGER_HOME_CURRENCY_UNRESOLVED instead of rounding at a
 * default scale.
 */
const logger = new Logger('LedgerBalanceGuard');

export const requireHomeCurrency = async (tenancyContext?: {
  getTenantMetadata: () => Promise<
    { baseCurrency?: string | null } | undefined
  >;
}): Promise<string> => {
  // The payload carries a fixed reason code; the underlying error is logged.
  let cause = tenancyContext ? 'no_base_currency' : 'no_tenancy_context';
  const baseCurrency = tenancyContext
    ? await tenancyContext
        .getTenantMetadata()
        .then((meta) => meta?.baseCurrency ?? null)
        .catch((err: unknown) => {
          cause = 'tenant_lookup_failed';
          logger.error(
            'Tenant lookup failed while resolving the home currency',
            err instanceof Error ? err.stack : String(err),
          );
          return null;
        })
    : null;
  if (!baseCurrency) {
    throw new ServiceError(
      LEDGER_HOME_CURRENCY_UNRESOLVED,
      'The home currency could not be resolved, so the foreign-currency entries cannot be rounded.',
      { cause },
    );
  }
  return baseCurrency;
};

/** True when any entry carries a rate other than 1 (the caller then needs the home currency). */
export const hasForeignEntries = (entries: ILedgerEntry[]): boolean =>
  entries.some((e) => !isHomeRate(e.exchangeRate));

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

const abs = (v: bigint) => (v < 0n ? -v : v);
const isBlank = (e: ILedgerEntry) => !e.debit && !e.credit;

/** Rounds one basis subgroup of a foreign transaction and places the residual. */
const roundForeignSubgroup = (
  entries: ILedgerEntry[],
  scale: number,
  transaction: string,
  taxAccountIds: ReadonlySet<number>,
) => {
  const units = (v: unknown) => toUnits(v, scale);
  const live = entries.filter((e) => !isBlank(e));
  for (const e of live) {
    e.debit = unitsToNumber(units(e.debit), scale);
    e.credit = unitsToNumber(units(e.credit), scale);
  }
  const signed = (e: ILedgerEntry) => units(e.debit) - units(e.credit);
  const diff = live.reduce((s, e) => s + signed(e), 0n);
  if (diff === 0n || live.length < 3) return;
  const maxResidual = BigInt(Math.ceil(live.length / 2));
  if (abs(diff) > maxResidual) return; // left for the balance check

  const byAmount = [...live].sort((a, b) => {
    const d = abs(signed(b)) - abs(signed(a));
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });
  // byAmount[0] is the control line. Every line moves by -diff in signed
  // terms; it may grow or shrink, but must stay on its side (never 0 or past it).
  // R10 (slice 3): tax lines keep round(tax x rate), so they take the residual
  // only when no other line can. A tax line is one on a tax payable account
  // (or, when those ids are not known, the accrual GLs' tax group 30). Not
  // taxRateId: upstream also sets it on taxed income/expense lines.
  const isTax = (e: ILedgerEntry) =>
    taxAccountIds.has(Number(e.accountId)) || e.indexGroup === 30;
  const candidates = [
    ...byAmount.slice(1).filter((e) => !isTax(e)),
    ...byAmount.slice(1).filter(isTax),
  ];
  const target = candidates.find((e) => {
    const s = signed(e);
    const next = s - diff;
    return s > 0n ? next > 0n : s < 0n ? next < 0n : false;
  });
  if (!target) {
    throw new ServiceError(
      LEDGER_ROUNDING_UNPLACEABLE,
      'The currency rounding difference could not be placed on any line of the transaction without changing its side.',
      { transaction, residualUnits: diff.toString(), scale },
    );
  }
  if (signed(target) > 0n) {
    target.debit = unitsToNumber(units(target.debit) - diff, scale);
  } else {
    target.credit = unitsToNumber(units(target.credit) + diff, scale);
  }
};

const inView = (entries: ILedgerEntry[], basis: AccountingBasis) =>
  entries.filter((e) => !e.basis || e.basis === basis);

const viewNet = (entries: ILedgerEntry[]) =>
  entries.reduce((s, e) => s + toMilli(e.debit) - toMilli(e.credit), 0n);

/** Normalizes the entries in place, then throws LEDGER_UNBALANCED if any transaction is out of balance. */
export const normalizeLedgerEntries = (
  entries: ILedgerEntry[],
  options: LedgerGuardOptions = {},
): void => {
  const scale = homeRoundingScale(options.homeCurrency);
  const taxAccountIds = new Set((options.taxAccountIds ?? []).map(Number));
  const transactions = groupBy(
    entries,
    (e) => `${e.transactionType ?? ''}:${e.transactionId ?? ''}`,
  );
  for (const [key, group] of transactions) {
    const foreign = hasForeignEntries(group);
    if (foreign) {
      for (const subgroup of groupBy(group, (e) =>
        String(e.basis ?? ''),
      ).values()) {
        roundForeignSubgroup(subgroup, scale, key, taxAccountIds);
      }
    }
    for (const basis of [AccountingBasis.Accrual, AccountingBasis.Cash]) {
      const view = inView(group, basis);
      const net = viewNet(view);
      // Foreign: exact after rounding. Home: one milli per live entry.
      const tolerance = foreign
        ? 0n
        : BigInt(view.filter((e) => !isBlank(e)).length);
      if (abs(net) > tolerance) {
        throw new ServiceError(
          LEDGER_UNBALANCED,
          'The transaction does not balance: total debits and credits differ.',
          { transaction: key, basis, differenceMilli: net.toString() },
        );
      }
    }
  }
};
