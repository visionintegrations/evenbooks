/**
 * A2 Class / Location (`/api/ob/dimensions/*`), feature-detected: a 404 means A2 is not installed (cached for the
 * session) and both dimensions are off. Lines carry `trackingCategories: [{categoryId, optionId}]`.
 */
import { ApiError } from '@/lib/api/errors';
import { bool } from '@/lib/api/normalize';
import type { DimensionOption, Dimensions } from '../types';
import { request } from './http';

interface RawSettings {
  trackClasses?: boolean | number;
  trackLocations?: boolean | number;
  classAssignment?: 'per_line' | 'per_transaction';
  locationLabel?: string;
  classCategoryId?: number | null;
  locationCategoryId?: number | null;
}

interface RawOption {
  id: number;
  name: string;
  active?: boolean | number;
}

export const NO_DIMENSIONS: Dimensions = {
  classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
  locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
};

let installed: boolean | null = null;

const mapOptions = (rows: RawOption[]): DimensionOption[] =>
  rows
    .filter((o) => o.active === undefined || bool(o.active))
    .map((o) => ({ id: String(o.id), name: o.name }));

export async function dimensions(): Promise<Dimensions> {
  if (installed === false) return NO_DIMENSIONS;
  let s: RawSettings;
  try {
    s = await request<RawSettings>('GET', '/api/ob/dimensions/settings');
    installed = true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      installed = false;
      return NO_DIMENSIONS;
    }
    throw err;
  }
  const classesOn = bool(s.trackClasses) && Boolean(s.classCategoryId);
  const locationsOn = bool(s.trackLocations) && Boolean(s.locationCategoryId);
  const [classes, locations] = await Promise.all([
    classesOn ? request<RawOption[]>('GET', '/api/ob/classes') : Promise.resolve([]),
    locationsOn ? request<RawOption[]>('GET', '/api/ob/locations') : Promise.resolve([]),
  ]);
  return {
    classes: {
      enabled: classesOn,
      categoryId: classesOn ? String(s.classCategoryId) : null,
      perTransaction: s.classAssignment === 'per_transaction',
      options: mapOptions(classes),
    },
    locations: {
      enabled: locationsOn,
      categoryId: locationsOn ? String(s.locationCategoryId) : null,
      label: s.locationLabel || 'Location',
      options: mapOptions(locations),
    },
  };
}

export function resetDimensions(): void {
  installed = null;
}

export interface RawTag {
  categoryId: number;
  optionId: number;
}

/** Line tags → `trackingCategories` for the enabled dimensions; undefined when there is nothing to send. */
export function trackingFor(
  dims: Dimensions,
  classId: string | null,
  locationId: string | null,
): RawTag[] | undefined {
  const tags: RawTag[] = [];
  if (dims.classes.enabled && dims.classes.categoryId && classId)
    tags.push({ categoryId: Number(dims.classes.categoryId), optionId: Number(classId) });
  if (dims.locations.enabled && dims.locations.categoryId && locationId)
    tags.push({ categoryId: Number(dims.locations.categoryId), optionId: Number(locationId) });
  return tags.length ? tags : undefined;
}

/** A saved line's tags → class / location option ids (by category). */
export function tagsFrom(
  dims: Dimensions,
  raw: RawTag[] | null | undefined,
): { classId: string | null; locationId: string | null } {
  const find = (categoryId: string | null) => {
    if (!categoryId) return null;
    const t = (raw ?? []).find((x) => String(x.categoryId) === categoryId);
    return t ? String(t.optionId) : null;
  };
  return { classId: find(dims.classes.categoryId), locationId: find(dims.locations.categoryId) };
}
