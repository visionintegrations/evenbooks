export const DIMENSION_SETTINGS_GROUP = 'ob_dimensions';

export type Dimension = 'class' | 'location';

/** QuickBooks "Assign classes": one to each row, or one to the transaction. */
export const CLASS_ASSIGNMENTS = ['per_line', 'per_transaction'] as const;
export type ClassAssignment = (typeof CLASS_ASSIGNMENTS)[number];

/** Labels QuickBooks offers for the Location dimension. */
export const LOCATION_LABELS = [
  'Location',
  'Business',
  'Department',
  'Division',
  'Property',
  'Store',
  'Territory',
];

export const DIMENSION_ERRORS = {
  INVALID_CLASS_ASSIGNMENT: 'INVALID_CLASS_ASSIGNMENT',
  INVALID_LOCATION_LABEL: 'INVALID_LOCATION_LABEL',
  CLASS_TRACKING_OFF: 'CLASS_TRACKING_OFF',
  LOCATION_TRACKING_OFF: 'LOCATION_TRACKING_OFF',
  INVALID_NAME: 'DIMENSION_OPTION_NAME_INVALID',
  NAME_EXISTS: 'DIMENSION_OPTION_NAME_EXISTS',
  OPTION_NOT_FOUND: 'DIMENSION_OPTION_NOT_FOUND',
  LOCATION_PER_TRANSACTION: 'LOCATION_PER_TRANSACTION',
  CLASS_PER_TRANSACTION: 'CLASS_PER_TRANSACTION',
  TRACKING_CATEGORIES_FEATURE_NOT_ENABLED:
    'TRACKING_CATEGORIES_FEATURE_NOT_ENABLED',
  INVALID_DIMENSION: 'INVALID_DIMENSION',
} as const;
