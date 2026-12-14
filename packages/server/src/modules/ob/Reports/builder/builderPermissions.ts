import { ForbiddenException } from '@nestjs/common';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import {
  CustomerAction,
  VendorAction,
} from '@/modules/Customers/types/Customers.types';
import { ItemAction } from '@/interfaces/Item';
import { isAdmin } from '../reportPermissions';
import type { Source } from './spec';

/**
 * Evenbooks M7.4d: who may run a builder report and who may see a saved one.
 * Running needs the same ability the matching standard report or list needs;
 * a private saved report is visible only to its creator and admins.
 */

interface AbilityLike {
  can: (action: string, subject: string) => boolean;
}

export const SOURCE_ABILITIES: Record<
  Source,
  Array<{ action: string; subject: string }>
> = {
  // Same as the Transaction Detail report (ObReportsController.transactions).
  transactions: [
    {
      action: ReportsAction.READ_GENERAL_LEDGET,
      subject: AbilitySubject.Report,
    },
  ],
  customers: [
    { action: CustomerAction.View, subject: AbilitySubject.Customer },
  ],
  vendors: [{ action: VendorAction.View, subject: AbilitySubject.Vendor }],
  items: [{ action: ItemAction.VIEW, subject: AbilitySubject.Item }],
};

export const canRunSource = (
  ability: AbilityLike | undefined,
  source: Source,
): boolean =>
  SOURCE_ABILITIES[source].every((a) => !!ability?.can(a.action, a.subject));

export const assertSourceAbility = (
  ability: AbilityLike | undefined,
  source: Source,
): void => {
  if (!canRunSource(ability, source)) {
    throw new ForbiddenException(
      `You do not have permission to report on ${source}.`,
    );
  }
};

/** Shared reports are visible org-wide; private ones to their creator and admins. */
export const canViewSavedReport = (
  row: { shared?: boolean | number | null; createdBy: number | null },
  userId: number | null | undefined,
  ability: AbilityLike | undefined,
): boolean =>
  row.shared === undefined ||
  row.shared === null ||
  Boolean(row.shared) ||
  isAdmin(ability) ||
  (row.createdBy !== null &&
    userId !== null &&
    userId !== undefined &&
    Number(row.createdBy) === Number(userId));
