/**
 * Evenbooks M7-3d: role abilities for mileage (listed in the role editor through the
 * upstream AbilitySchema). Admins have them through `manage all`.
 *
 * `Manage` is capitalised on purpose: CASL treats a lowercase `manage` as "every action".
 */
export const ObMileageSubject = 'Mileage' as const;

export const ObMileageAction = {
  /** Trips, vehicles, rates, settings and the mileage deduction report. */
  View: 'View',
  /** Add, edit and delete trips, vehicles and mileage rates. */
  Manage: 'Manage',
} as const;
