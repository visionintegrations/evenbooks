import type { SalesTaxAbilities } from '@/data/types';
import { useCan } from '@/lib/permissions';
import { salesTaxAbilities } from './sales-tax-logic';

/** Sales tax actions the signed-in user's role allows (all false while the role loads). */
export function useSalesTaxAbilities(): SalesTaxAbilities {
  return salesTaxAbilities(useCan());
}
