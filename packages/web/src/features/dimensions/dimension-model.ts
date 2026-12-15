import type { DimensionKind } from '@/data/lists/types';
import type { DimensionSettings } from '@/data/types';

/** "Department" → "Departments", "Property" → "Properties". */
export function plural(label: string): string {
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/i.test(label)) return `${label}es`;
  return `${label}s`;
}

export interface DimensionTab {
  kind: DimensionKind;
  to: '/classes' | '/locations';
  /** Singular, e.g. "Class", "Department". */
  singular: string;
  /** Tab and heading, e.g. "Classes", "Departments". */
  title: string;
  enabled: boolean;
}

/** The two tabs, labelled from the company's settings (null: categories not installed, both off). */
export function dimensionTabs(s: DimensionSettings | null | undefined): DimensionTab[] {
  const label = s?.locationLabel || 'Location';
  return [
    { kind: 'class', to: '/classes', singular: 'Class', title: 'Classes', enabled: Boolean(s?.trackClasses) },
    {
      kind: 'location',
      to: '/locations',
      singular: label,
      title: plural(label),
      enabled: Boolean(s?.trackLocations),
    },
  ];
}
