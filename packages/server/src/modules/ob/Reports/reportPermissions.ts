import { ForbiddenException } from '@nestjs/common';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';

/**
 * Evenbooks C3: report abilities. Saving, editing and deleting a saved report
 * needs its own ability on the Report subject (listed in the role editor);
 * admins have it through `manage all`.
 */
export const ObReportsAction = {
  MANAGE_SAVED_REPORTS: 'manage-saved-reports',
} as const;

interface AbilityLike {
  can: (action: string, subject: string) => boolean;
}

/** The engine report ability that guards each endpoint/type pair. */
export const reportActionFor = (
  endpoint: 'open-documents' | 'document-list',
  type: string,
): string => {
  if (endpoint === 'open-documents') {
    return type === 'bill'
      ? ReportsAction.READ_AP_AGING_SUMMARY
      : ReportsAction.READ_AR_AGING_SUMMARY;
  }
  return type === 'bill_payment'
    ? ReportsAction.READ_VENDORS_TRANSACTIONS
    : ReportsAction.READ_CUSTOMERS_TRANSACTIONS;
};

export const assertReportAbility = (
  ability: AbilityLike | undefined,
  action: string,
): void => {
  if (!ability?.can(action, AbilitySubject.Report)) {
    throw new ForbiddenException(
      `You do not have permission to ${action} ${AbilitySubject.Report}`,
    );
  }
};

export const isAdmin = (ability: AbilityLike | undefined): boolean =>
  Boolean(ability?.can('manage', 'all'));

/** Saved reports are read org-wide; only the creator or an admin may change one. */
export const canModifySavedReport = (
  row: { createdBy: number | null },
  userId: number | null | undefined,
  ability: AbilityLike | undefined,
): boolean =>
  isAdmin(ability) ||
  (row.createdBy !== null &&
    userId !== null &&
    userId !== undefined &&
    Number(row.createdBy) === Number(userId));
