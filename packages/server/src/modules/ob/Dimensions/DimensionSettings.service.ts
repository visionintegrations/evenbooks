import { Inject, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { Features } from '@/common/types/Features';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TrackingCategory } from '@/modules/TrackingCategories/models/TrackingCategory';
import { TrackingCategoryOption } from '@/modules/TrackingCategories/models/TrackingCategoryOption';
import { TRACKING_CATEGORY_MODULES } from '@/modules/TrackingCategories/types/TrackingCategory.types';
import {
  CLASS_ASSIGNMENTS,
  ClassAssignment,
  DIMENSION_ERRORS,
  DIMENSION_SETTINGS_GROUP,
  Dimension,
  LOCATION_LABELS,
} from './Dimensions.constants';

export interface DimensionSettings {
  trackClasses: boolean;
  trackLocations: boolean;
  classAssignment: ClassAssignment;
  locationLabel: string;
  classCategoryId: number | null;
  locationCategoryId: number | null;
  /** Engine feature flag `tracking_categories`. */
  trackingCategoriesEnabled: boolean;
}

export interface EditDimensionSettings {
  trackClasses?: boolean;
  trackLocations?: boolean;
  classAssignment?: ClassAssignment;
  locationLabel?: string;
}

const asBool = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 'true';

const asId = (value: unknown): number | null => {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
};

/**
 * Evenbooks A2: per-company "Track classes" / "Track locations" settings
 * (QuickBooks Settings → Advanced → Categories). Classes and Locations are
 * two system tracking categories created on first use; the engine's tracking
 * categories carry the data, so nothing is duplicated.
 */
@Injectable()
export class DimensionSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: () => Promise<SettingsStore>,
    @Inject(TrackingCategory.name)
    private readonly categoryModel: TenantModelProxy<typeof TrackingCategory>,
    @Inject(TrackingCategoryOption.name)
    private readonly optionModel: TenantModelProxy<
      typeof TrackingCategoryOption
    >,
  ) {}

  private read(store: SettingsStore, key: string) {
    return store.get({ group: DIMENSION_SETTINGS_GROUP, key });
  }

  public async getSettings(): Promise<DimensionSettings> {
    const store = await this.settingsStore();
    const classAssignment = this.read(store, 'class_assignment');
    const locationLabel = this.read(store, 'location_label');

    return {
      trackClasses: asBool(this.read(store, 'track_classes')),
      trackLocations: asBool(this.read(store, 'track_locations')),
      classAssignment: CLASS_ASSIGNMENTS.includes(classAssignment)
        ? classAssignment
        : 'per_line',
      locationLabel: LOCATION_LABELS.includes(locationLabel)
        ? locationLabel
        : 'Location',
      classCategoryId: asId(this.read(store, 'class_category_id')),
      locationCategoryId: asId(this.read(store, 'location_category_id')),
      trackingCategoriesEnabled: asBool(
        store.get({ group: 'features', key: Features.TRACKING_CATEGORIES }),
      ),
    };
  }

  public async editSettings(
    dto: EditDimensionSettings,
  ): Promise<DimensionSettings> {
    if (
      dto.classAssignment !== undefined &&
      !CLASS_ASSIGNMENTS.includes(dto.classAssignment)
    ) {
      throw new ServiceError(DIMENSION_ERRORS.INVALID_CLASS_ASSIGNMENT);
    }
    if (
      dto.locationLabel !== undefined &&
      !LOCATION_LABELS.includes(dto.locationLabel)
    ) {
      throw new ServiceError(DIMENSION_ERRORS.INVALID_LOCATION_LABEL);
    }
    const current = await this.getSettings();
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: DIMENSION_SETTINGS_GROUP, key, value });

    const next = {
      trackClasses: dto.trackClasses ?? current.trackClasses,
      trackLocations: dto.trackLocations ?? current.trackLocations,
      classAssignment: dto.classAssignment ?? current.classAssignment,
      locationLabel: dto.locationLabel ?? current.locationLabel,
    };
    const classCategoryId = await this.syncCategory(
      'class',
      current.classCategoryId,
      next.trackClasses,
    );
    const locationCategoryId = await this.syncCategory(
      'location',
      current.locationCategoryId,
      next.trackLocations,
    );
    set('track_classes', next.trackClasses ? '1' : '0');
    set('track_locations', next.trackLocations ? '1' : '0');
    set('class_assignment', next.classAssignment);
    set('location_label', next.locationLabel);
    if (classCategoryId) set('class_category_id', String(classCategoryId));
    if (locationCategoryId)
      set('location_category_id', String(locationCategoryId));

    if (next.trackClasses || next.trackLocations) {
      // Turning a dimension on turns on the engine feature; turning both off
      // leaves it as is (manual-journal categories may still use it).
      store.set({
        group: 'features',
        key: Features.TRACKING_CATEGORIES,
        value: true,
      });
    }
    await store.save();
    return this.getSettings();
  }

  /**
   * Creates (or re-activates / deactivates) the system category of a
   * dimension. Deactivating keeps every tag and report intact.
   */
  private async syncCategory(
    dimension: Dimension,
    categoryId: number | null,
    enabled: boolean,
  ): Promise<number | null> {
    const existing = categoryId
      ? await this.categoryModel().query().findById(categoryId)
      : null;

    if (existing) {
      if (Boolean(existing.active) !== enabled) {
        await this.categoryModel()
          .query()
          .findById(existing.id)
          .patch({ active: enabled });
      }
      return existing.id;
    }
    if (!enabled) return null;

    const name = dimension === 'class' ? 'Class' : 'Location';
    const sameName = await this.categoryModel().query().findOne({ name });
    const created =
      sameName ??
      (await this.categoryModel()
        .query()
        .insert({
          name,
          description:
            dimension === 'class'
              ? 'Evenbooks classes (QuickBooks "Track classes")'
              : 'Evenbooks locations (QuickBooks "Track locations")',
          active: true,
          modules: [...TRACKING_CATEGORY_MODULES],
        }));

    if (sameName) {
      await this.categoryModel()
        .query()
        .findById(sameName.id)
        .patch({ active: true, modules: [...TRACKING_CATEGORY_MODULES] });
    }
    return created.id;
  }

  /** Category id of an enabled dimension, or a ServiceError. */
  public async getDimensionCategoryId(dimension: Dimension): Promise<number> {
    const settings = await this.getSettings();
    const enabled =
      dimension === 'class' ? settings.trackClasses : settings.trackLocations;
    const categoryId =
      dimension === 'class'
        ? settings.classCategoryId
        : settings.locationCategoryId;

    if (!enabled || !categoryId) {
      throw new ServiceError(
        dimension === 'class'
          ? DIMENSION_ERRORS.CLASS_TRACKING_OFF
          : DIMENSION_ERRORS.LOCATION_TRACKING_OFF,
      );
    }
    return categoryId;
  }

  /** Lists the options of a dimension (QuickBooks Classes / Locations list). */
  public async getOptions(dimension: Dimension, includeInactive = false) {
    const categoryId = await this.getDimensionCategoryId(dimension);

    return this.optionModel()
      .query()
      .where('categoryId', categoryId)
      .modify((q) => {
        if (!includeInactive) q.where('active', true);
      })
      .orderBy('name', 'asc');
  }

  /** Adds an option (a class or a location). */
  public async createOption(dimension: Dimension, name: string) {
    const categoryId = await this.getDimensionCategoryId(dimension);
    const trimmed = (name ?? '').trim();

    if (!trimmed) {
      throw new ServiceError(DIMENSION_ERRORS.INVALID_NAME);
    }
    const duplicate = await this.optionModel()
      .query()
      .where('categoryId', categoryId)
      .where('name', trimmed)
      .first();

    if (duplicate) {
      throw new ServiceError(DIMENSION_ERRORS.NAME_EXISTS);
    }
    return this.optionModel()
      .query()
      .insertAndFetch({ categoryId, name: trimmed, active: true });
  }

  /** Renames or (de)activates an option. */
  public async editOption(
    dimension: Dimension,
    optionId: number,
    dto: { name?: string; active?: boolean },
  ) {
    const categoryId = await this.getDimensionCategoryId(dimension);
    const option = await this.optionModel()
      .query()
      .findById(optionId)
      .where('categoryId', categoryId);

    if (!option) {
      throw new ServiceError(DIMENSION_ERRORS.OPTION_NOT_FOUND);
    }
    const patch: { name?: string; active?: boolean } = {};

    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) throw new ServiceError(DIMENSION_ERRORS.INVALID_NAME);
      const duplicate = await this.optionModel()
        .query()
        .where('categoryId', categoryId)
        .where('name', trimmed)
        .whereNot('id', optionId)
        .first();
      if (duplicate) throw new ServiceError(DIMENSION_ERRORS.NAME_EXISTS);
      patch.name = trimmed;
    }
    if (dto.active !== undefined) patch.active = dto.active;

    return this.optionModel().query().patchAndFetchById(optionId, patch);
  }
}
