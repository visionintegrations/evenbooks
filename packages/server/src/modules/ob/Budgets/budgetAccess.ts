import { ForbiddenException } from '@nestjs/common';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import type { BudgetSubdivision } from './budgetMath';

/**
 * Evenbooks M7.4c: permission gates that depend on the request body or on
 * the budget's settings, so they cannot be route decorators.
 */
export interface AbilityLike {
  can: (action: string, subject: string) => boolean;
}

/** Pre-filling reads Profit and Loss actuals: needs the P&L report ability. */
export const assertPrefillAllowed = (
  ability: AbilityLike | undefined,
  prefillYear: number | null | undefined,
): void => {
  if (!prefillYear) return;
  if (!ability?.can(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)) {
    throw new ForbiddenException(
      'Pre-filling a budget from actuals needs permission to view the Profit and Loss.',
    );
  }
};

/** Customer subdivisions show customer names and amounts: needs Customer view. */
export const assertSubdivisionAllowed = (
  ability: AbilityLike | undefined,
  subdivideBy: BudgetSubdivision | undefined,
): void => {
  if (subdivideBy !== 'customer') return;
  if (!ability?.can(CustomerAction.View, AbilitySubject.Customer)) {
    throw new ForbiddenException(
      'Budgets by customer need permission to view customers.',
    );
  }
};
