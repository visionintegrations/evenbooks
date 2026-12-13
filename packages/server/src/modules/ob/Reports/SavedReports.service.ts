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

type AbilityLike = { can: (action: string, subject: string) => boolean };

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
  ) {}

  public list() {
    return this.model().query().orderBy('name');
  }

  public async get(id: number) {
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

  public async create(input: SavedReportInput) {
    const res = validateSavedReport(input);
    if ('error' in res) throw new ServiceError(SAVED_REPORT_ERRORS[res.error]);
    await this.assertNameFree(res.value.name!);
    try {
      return await this.model()
        .query()
        .insertAndFetch({
          name: res.value.name,
          reportType: res.value.reportType,
          options: res.value.options ?? {},
          createdBy: this.cls.get('userId') ?? null,
        });
    } catch (err) {
      if (isDuplicate(err)) {
        throw new ServiceError(SAVED_REPORT_ERRORS.SAVED_REPORT_NAME_TAKEN);
      }
      throw err;
    }
  }

  public async edit(
    id: number,
    input: SavedReportInput,
    ability?: AbilityLike,
  ) {
    await this.assertCanModify(id, ability);
    const res = validateSavedReport(input, true);
    if ('error' in res) throw new ServiceError(SAVED_REPORT_ERRORS[res.error]);
    if (res.value.name) await this.assertNameFree(res.value.name, id);
    try {
      return await this.model().query().patchAndFetchById(id, res.value);
    } catch (err) {
      if (isDuplicate(err)) {
        throw new ServiceError(SAVED_REPORT_ERRORS.SAVED_REPORT_NAME_TAKEN);
      }
      throw err;
    }
  }

  public async delete(id: number, ability?: AbilityLike) {
    await this.assertCanModify(id, ability);
    await this.model().query().deleteById(id);
    return { id };
  }

  /** Saved reports are shared org-wide for reading; only the creator or an admin may change one. */
  private async assertCanModify(id: number, ability?: AbilityLike) {
    const row = await this.get(id);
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
      throw new ServiceError(SAVED_REPORT_ERRORS.SAVED_REPORT_NAME_TAKEN);
    }
  }
}
