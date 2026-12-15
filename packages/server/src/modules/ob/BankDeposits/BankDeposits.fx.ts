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
import { homeCents, toCents, type Cents } from '@/modules/ob/Fx/fx-money';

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
