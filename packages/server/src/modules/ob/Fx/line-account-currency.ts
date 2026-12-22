import { Account } from '@/modules/Accounts/models/Account.model';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';

/**
 * Evenbooks: whether a line account is in a currency that is neither the document's nor the home
 * currency, the rule manual journals use. An account without a currency is in the home currency.
 */
export const hasAccountInOtherCurrency = async (
  accounts: Pick<Account, 'currencyCode'>[],
  documentCurrency: string | null | undefined,
  tenancyContext: TenancyContext,
): Promise<boolean> => {
  const others = accounts.filter(
    ({ currencyCode }) => currencyCode && currencyCode !== documentCurrency,
  );
  if (!others.length) {
    return false;
  }
  const { baseCurrency } = await tenancyContext.getTenantMetadata();

  return others.some(({ currencyCode }) => currencyCode !== baseCurrency);
};
