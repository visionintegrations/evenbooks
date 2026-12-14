import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { canModifySavedReport } from '../reportPermissions';
import { ObReportGroup } from './models/ObReportGroup.model';

type AbilityLike = { can: (action: string, subject: string) => boolean };

export const REPORT_GROUP_ERRORS = {
  REPORT_GROUP_NAME_REQUIRED: 'REPORT_GROUP_NAME_REQUIRED',
  REPORT_GROUP_NAME_TAKEN: 'REPORT_GROUP_NAME_TAKEN',
  REPORT_GROUP_NOT_FOUND: 'REPORT_GROUP_NOT_FOUND',
} as const;

export const normaliseGroupName = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  return name && name.length <= 100 ? name : null;
};

const isDuplicate = (err: any) =>
  err?.name === 'UniqueViolationError' ||
  err?.code === 'ER_DUP_ENTRY' ||
  err?.nativeError?.code === 'ER_DUP_ENTRY';

/**
 * Evenbooks M7.4d: report groups ("Add to group" in the Save dialog). Deleting
 * a group keeps its reports (their group_id becomes null).
 */
@Injectable()
export class ReportGroupsService {
  constructor(
    @Inject(ObReportGroup.name)
    private readonly model: TenantModelProxy<typeof ObReportGroup>,
    private readonly cls: ClsService,
  ) {}

  public list() {
    return this.model().query().orderBy('name');
  }

  public async create(rawName: unknown) {
    const name = this.checkName(rawName);
    await this.assertNameFree(name);
    try {
      return await this.model()
        .query()
        .insertAndFetch({ name, createdBy: this.cls.get('userId') ?? null });
    } catch (err) {
      if (isDuplicate(err))
        throw new ServiceError(REPORT_GROUP_ERRORS.REPORT_GROUP_NAME_TAKEN);
      throw err;
    }
  }

  public async rename(id: number, rawName: unknown, ability?: AbilityLike) {
    await this.assertCanModify(id, ability);
    const name = this.checkName(rawName);
    await this.assertNameFree(name, id);
    try {
      return await this.model().query().patchAndFetchById(id, { name });
    } catch (err) {
      if (isDuplicate(err))
        throw new ServiceError(REPORT_GROUP_ERRORS.REPORT_GROUP_NAME_TAKEN);
      throw err;
    }
  }

  public async delete(id: number, ability?: AbilityLike) {
    await this.assertCanModify(id, ability);
    await this.model().query().deleteById(id);
    return { id };
  }

  private checkName(raw: unknown) {
    const name = normaliseGroupName(raw);
    if (!name) {
      throw new ServiceError(
        REPORT_GROUP_ERRORS.REPORT_GROUP_NAME_REQUIRED,
        'Give the group a name of up to 100 characters.',
      );
    }
    return name;
  }

  private async assertCanModify(id: number, ability?: AbilityLike) {
    const row = await this.model().query().findById(id);
    if (!row) {
      throw new ServiceError(
        REPORT_GROUP_ERRORS.REPORT_GROUP_NOT_FOUND,
        'Report group not found.',
        undefined,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!canModifySavedReport(row, this.cls.get('userId'), ability)) {
      throw new ForbiddenException(
        'Only the person who created this group or an admin can change it.',
      );
    }
    return row;
  }

  private async assertNameFree(name: string, exceptId?: number) {
    const query = this.model().query().where('name', name);
    if (exceptId) query.whereNot('id', exceptId);
    if (await query.first()) {
      throw new ServiceError(REPORT_GROUP_ERRORS.REPORT_GROUP_NAME_TAKEN);
    }
  }
}
