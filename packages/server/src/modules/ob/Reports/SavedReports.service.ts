import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObSavedReport } from './models/ObSavedReport.model';
import {
  SAVED_REPORT_ERRORS,
  SavedReportInput,
  validateSavedReport,
} from './savedReports.utils';
import { canModifySavedReport } from './reportPermissions';
import { canViewSavedReport } from './builder/builderPermissions';
import { ReportBuilderService } from './builder/ReportBuilder.service';
import { ObReportGroup } from './builder/models/ObReportGroup.model';
import { SPEC_VERSION } from './builder/spec';

type AbilityLike = { can: (action: string, subject: string) => boolean };

/**
 * Names are unique per organization (the C3 index), private reports included.
 * One generic error for every clash, so a name clash never says whether the
 * other report is one the caller can see (no probing for private report names).
 */
const nameUnavailable = () =>
  new ServiceError(
    SAVED_REPORT_ERRORS.SAVED_REPORT_NAME_TAKEN,
    'This name can’t be used. Choose a different name.',
  );

const isDuplicate = (err: any) =>
  err?.name === 'UniqueViolationError' ||
  err?.code === 'ER_DUP_ENTRY' ||
  err?.nativeError?.code === 'ER_DUP_ENTRY';

/** Evenbooks C3: saved report customisations (per organization). */
@Injectable()
export class SavedReportsService {
  constructor(
    @Inject(ObSavedReport.name)
    private readonly model: TenantModelProxy<typeof ObSavedReport>,
    private readonly cls: ClsService,
    private readonly builder: ReportBuilderService,
    @Inject(ObReportGroup.name)
    private readonly groupModel: TenantModelProxy<typeof ObReportGroup>,
  ) {}

  /** Evenbooks M7.4d: shared reports, plus the caller's private ones (admins see all). */
  public async list(ability?: AbilityLike) {
    const rows = await this.model().query().orderBy('name');
    const userId = this.cls.get('userId');
    return rows
      .filter((r) => canViewSavedReport(r, userId, ability))
      .map((r) => SavedReportsService.present(r));
  }

  private static present(row: ObSavedReport) {
    return Object.assign(row, {
      shared: row.shared === undefined ? true : Boolean(row.shared),
      groupId: row.groupId ?? null,
    });
  }

  /** A saved report the caller may see; a private report of someone else is a 404. */
  public async get(id: number, ability?: AbilityLike) {
    const row = await this.find(id);
    if (!canViewSavedReport(row, this.cls.get('userId'), ability)) {
      throw new ServiceError(
        SAVED_REPORT_ERRORS.SAVED_REPORT_NOT_FOUND,
        'Saved report not found.',
        undefined,
        HttpStatus.NOT_FOUND,
      );
    }
    return SavedReportsService.present(row);
  }

  private async find(id: number) {
    const row = await this.model().query().findById(id);
    if (!row) {
      throw new ServiceError(
        SAVED_REPORT_ERRORS.SAVED_REPORT_NOT_FOUND,
        'Saved report not found.',
        undefined,
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
  }

  public async create(input: SavedReportInput, ability?: AbilityLike) {
    const res = validateSavedReport(input);
    if ('error' in res) throw new ServiceError(SAVED_REPORT_ERRORS[res.error]);
    await this.assertNameFree(res.value.name!);
    const extra = await this.builderFields(
      res.value.reportType!,
      res.value,
      ability,
    );
    try {
      const row = await this.model()
        .query()
        .insertAndFetch({
          name: res.value.name,
          reportType: res.value.reportType,
          options: extra.options ?? res.value.options ?? {},
          createdBy: this.cls.get('userId') ?? null,
          groupId: res.value.groupId ?? null,
          shared: res.value.shared ?? true,
          specVersion: extra.specVersion,
        });
      return SavedReportsService.present(row);
    } catch (err) {
      if (isDuplicate(err)) {
        throw nameUnavailable();
      }
      throw err;
    }
  }

  public async edit(
    id: number,
    input: SavedReportInput,
    ability?: AbilityLike,
  ) {
    const current = await this.assertCanModify(id, ability);
    const res = validateSavedReport(
      {
        ...input,
        reportType:
          input.reportType ?? (input.options ? current.reportType : undefined),
      },
      true,
    );
    if ('error' in res) throw new ServiceError(SAVED_REPORT_ERRORS[res.error]);
    if (res.value.name) await this.assertNameFree(res.value.name, id);
    const type = res.value.reportType ?? current.reportType;
    const extra =
      res.value.options || res.value.reportType || res.value.groupId
        ? await this.builderFields(type, res.value, ability)
        : { options: undefined, specVersion: undefined };
    const patch: Record<string, unknown> = { ...res.value };
    if (extra.options) patch.options = extra.options;
    if (extra.specVersion !== undefined) patch.specVersion = extra.specVersion;
    try {
      return SavedReportsService.present(
        await this.model().query().patchAndFetchById(id, patch),
      );
    } catch (err) {
      if (isDuplicate(err)) {
        throw nameUnavailable();
      }
      throw err;
    }
  }

  public async delete(id: number, ability?: AbilityLike) {
    await this.assertCanModify(id, ability);
    await this.model().query().deleteById(id);
    return { id };
  }

  /**
   * Evenbooks M7.4d: a builder report's spec is validated (and normalised)
   * before it is saved, and its group must exist.
   */
  private async builderFields(
    reportType: string,
    value: { options?: Record<string, unknown>; groupId?: number | null },
    ability?: AbilityLike,
  ): Promise<{
    options?: Record<string, unknown>;
    specVersion?: number | null;
  }> {
    if (value.groupId) {
      const group = await this.groupModel().query().findById(value.groupId);
      if (!group)
        throw new ServiceError(SAVED_REPORT_ERRORS.REPORT_GROUP_NOT_FOUND);
    }
    if (reportType !== 'custom') return { specVersion: null };
    if (!value.options) return {};
    const spec = await this.builder.validate(value.options.spec, ability);
    return { options: { ...value.options, spec }, specVersion: SPEC_VERSION };
  }

  /** Visible saved reports may be changed only by their creator or an admin. */
  private async assertCanModify(id: number, ability?: AbilityLike) {
    const row = await this.get(id, ability);
    if (!canModifySavedReport(row, this.cls.get('userId'), ability)) {
      throw new ForbiddenException(
        'Only the person who saved this report or an admin can change it.',
      );
    }
    return row;
  }

  private async assertNameFree(name: string, exceptId?: number) {
    const query = this.model().query().where('name', name);
    if (exceptId) query.whereNot('id', exceptId);
    if (await query.first()) {
      throw nameUnavailable();
    }
  }
}
