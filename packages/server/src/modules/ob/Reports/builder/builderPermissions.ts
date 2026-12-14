import { ForbiddenException } from '@nestjs/common';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import {
  CustomerAction,
  VendorAction,
} from '@/modules/Customers/types/Customers.types';
import { ItemAction } from '@/interfaces/Item';
import { isAdmin } from '../reportPermissions';
import { SOURCES, type Source } from './spec';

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

/**
 * Pre-validation check on a raw spec: when its source is a known one, the
 * caller must be able to run it (an unknown source fails validation next).
 */
export const assertRawSourceAbility = (
  ability: AbilityLike | undefined,
  raw: unknown,
): void => {
  const source = (raw as { source?: unknown } | null)?.source;
  if (SOURCES.includes(source as Source))
    assertSourceAbility(ability, source as Source);
};

/** Report groups: any user who can run a builder source or read any report. */
export const canReadAnyReport = (ability: AbilityLike | undefined): boolean =>
  SOURCES.some((s) => canRunSource(ability, s)) ||
  Object.values(ReportsAction).some(
    (action) => !!ability?.can(action, AbilitySubject.Report),
  );

export const assertCanReadAnyReport = (
  ability: AbilityLike | undefined,
): void => {
  if (!canReadAnyReport(ability)) {
    throw new ForbiddenException('You do not have permission to read reports.');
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
