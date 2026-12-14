import { ForbiddenException } from '@nestjs/common';

/**
 * Evenbooks M7.2: role abilities for projects, time and employees (listed in the role
 * editor through the upstream AbilitySchema). Admins have them through `manage all`.
 */
export const ObProjectSubject = {
  Project: 'Project',
  TimeActivity: 'TimeActivity',
  Employee: 'Employee',
} as const;

export const ObProjectAction = {
  View: 'View',
  Create: 'Create',
  Edit: 'Edit',
  Delete: 'Delete',
  /** Cost rates, labor cost and profitability. */
  ViewCosts: 'view-costs',
  /** Employees and their cost rates. */
  Manage: 'manage-employees',
} as const;

interface AbilityLike {
  can: (action: string, subject: string) => boolean;
}

/**
 * A weekly timesheet save is an Edit that may also insert and delete entries: those parts
 * need the TimeActivity Create / Delete abilities too.
 */
export const assertTimesheetAbilities = (
  plan: { inserts: unknown[]; updates: unknown[]; deletes: unknown[] },
  ability: AbilityLike | undefined,
): void => {
  const need: string[] = [];
  if (plan.updates.length) need.push(ObProjectAction.Edit);
  if (plan.inserts.length) need.push(ObProjectAction.Create);
  if (plan.deletes.length) need.push(ObProjectAction.Delete);
  for (const action of need) {
    if (!ability?.can(action, ObProjectSubject.TimeActivity)) {
      throw new ForbiddenException(
        `You do not have permission to ${action} ${ObProjectSubject.TimeActivity}`,
      );
    }
  }
};

export const canViewCosts = (ability: AbilityLike | undefined): boolean =>
  Boolean(
    ability?.can('manage', 'all') ||
      ability?.can(ObProjectAction.ViewCosts, ObProjectSubject.Project),
  );

/**
 * Contact details, notes and the default bill rate of employees need Employee
 * `manage-employees`; TimeActivity View alone sees the minimal employee shape.
 */
export const canManageEmployees = (ability: AbilityLike | undefined): boolean =>
  Boolean(
    ability?.can('manage', 'all') ||
      ability?.can(ObProjectAction.Manage, ObProjectSubject.Employee),
  );
