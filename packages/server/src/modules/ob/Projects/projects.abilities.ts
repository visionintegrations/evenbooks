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

export const canViewCosts = (ability: AbilityLike | undefined): boolean =>
  Boolean(
    ability?.can('manage', 'all') ||
      ability?.can(ObProjectAction.ViewCosts, ObProjectSubject.Project),
  );
