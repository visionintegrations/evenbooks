import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Account } from '@/modules/Accounts/models/Account.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  ACCOUNT_DETAIL_TYPE_GROUPS,
  ACCOUNT_DETAIL_TYPES,
  DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE,
  resolveDefaultDetailType,
} from './AccountDetailTypes.catalogue';
import { validateDetailTypeOrThrow } from './AccountDetailTypes.validate';

@Injectable()
export class AccountDetailTypesService {
  constructor(
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  /** The catalogue, optionally only the detail types usable with one engine account type. */
  public getCatalogue(accountType?: string) {
    const detailTypes = ACCOUNT_DETAIL_TYPES.filter(
      (d) => !accountType || d.accountTypes.includes(accountType),
    ).map((d) => ({
      ...d,
      isDefaultFor: Object.entries(DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE)
        .filter(([, key]) => key === d.key)
        .map(([type]) => type),
    }));
    return { groups: ACCOUNT_DETAIL_TYPE_GROUPS, detailTypes };
  }

  /** Assigns a detail type to an existing account; null resets it to the default. */
  public async assignDetailType(accountId: number, detailType: string | null) {
    const account = await this.accountModel().query().findById(accountId);
    if (!account) {
      throw new ServiceError(
        'ACCOUNT_NOT_FOUND',
        'The account was not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    validateDetailTypeOrThrow(detailType, account.accountType);
    const value =
      detailType ?? resolveDefaultDetailType(account.accountType, account.slug);

    await this.accountModel()
      .query()
      .findById(accountId)
      .patch({ detailType: value });
    return { id: accountId, detailType: value };
  }
}
