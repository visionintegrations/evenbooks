/**
 * Evenbooks M8-FX slice 3: bank deposits into a foreign bank account.
 * - Selected payments / receipts must be in the deposit account's currency
 *   (a home deposit takes any: they sit in Undeposited Funds at home value).
 * - Line and cash-back accounts carrying a foreign currency must be in the
 *   deposit currency.
 * - Items leave Undeposited Funds at the home value they went in with;
 *   added lines and cash back convert at the deposit rate (exact decimal).
 */
import { fxError } from '@/modules/ob/Fx/fx.errors';
import {
  homeCents,
  isHomeRate,
  toCents,
  toUnits,
  type Cents,
} from '@/modules/ob/Fx/fx-money';

/** Milli-units (same as BankDeposits.utils toMilli; local to avoid an import cycle). */
const toMilli = (v: unknown): number => Number(toUnits(v, 3));

/** Ledger reference type each selectable item posts under. */
export const ITEM_REFERENCE_TYPE = {
  payment_received: 'PaymentReceive',
  sale_receipt: 'SaleReceipt',
} as const;

/**
 * Home milli-units a document posted to `accountId` (accrual view: rows with
 * no basis or the accrual basis), summed from the given ledger rows, or null
 * when it posted none there.
 */
export const postedAccountHome = (
  rows: Array<{ debit?: unknown; credit?: unknown }>,
): number | null =>
  rows.length
    ? rows.reduce<number>((s, r) => s + toMilli(r.debit) - toMilli(r.credit), 0)
    : null;

/**
 * Home milli-units an item went into Undeposited Funds with: what its own
 * posting put there, else round(amount x rate) to cents (never a float product).
 */
export const itemHomeMilli = (
  posted: number | null,
  doc: { amount: unknown; exchangeRate?: unknown; localAmount?: unknown },
): number => {
  if (posted !== null) return posted;
  if (isHomeRate(doc.exchangeRate ?? 1)) {
    return toMilli(doc.localAmount ?? doc.amount);
  }
  return Number(homeCents(doc.amount, doc.exchangeRate)) * 10;
};

export const assertDepositItemCurrency = (
  itemCurrency: string | null | undefined,
  depositCurrency: string,
  baseCurrency: string,
  item?: { type: string; id: number },
): void => {
  if (depositCurrency === baseCurrency) return;
  const ccy = itemCurrency || baseCurrency;
  if (ccy !== depositCurrency) {
    throw fxError(
      'CURRENCY_MISMATCH',
      `Only ${depositCurrency} payments can be deposited into a ${depositCurrency} account; this one is in ${ccy}.`,
      {
        field: 'items',
        ...(item ?? {}),
        currencyCode: ccy,
        allowed: [depositCurrency],
      },
    );
  }
};

export const assertDepositAccountCurrencies = (
  accounts: Array<{ id: number; currencyCode?: string | null }>,
  lineAccountIds: number[],
  cashBackAccountIds: number[],
  depositCurrency: string,
  baseCurrency: string,
): void => {
  const byId = new Map(accounts.map((a) => [Number(a.id), a]));
  const check = (ids: number[], field: string) => {
    for (const id of ids) {
      const ccy = byId.get(Number(id))?.currencyCode || baseCurrency;
      if (ccy !== baseCurrency && ccy !== depositCurrency) {
        throw fxError(
          'CURRENCY_MISMATCH',
          `The account must be in ${baseCurrency}${depositCurrency !== baseCurrency ? ` or ${depositCurrency}` : ''}, not ${ccy}.`,
          {
            field,
            accountId: Number(id),
            currencyCode: ccy,
            allowed: [...new Set([baseCurrency, depositCurrency])],
          },
        );
      }
    }
  };
  check(lineAccountIds, 'lines');
  check(cashBackAccountIds, 'cash_back_account_id');
};

/** Home cents of a deposit line: the item's own home value, else amount x deposit rate. */
export const depositLineHome = (
  line: { amount: number | string; homeAmount?: number | string | null },
  rate: unknown,
): Cents =>
  line.homeAmount !== undefined && line.homeAmount !== null
    ? toCents(line.homeAmount)
    : homeCents(line.amount, rate);
