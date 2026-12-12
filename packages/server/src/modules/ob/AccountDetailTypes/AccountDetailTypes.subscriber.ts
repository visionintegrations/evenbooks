import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { Account } from '@/modules/Accounts/models/Account.model';
import { IAccountEventCreatingPayload } from '@/modules/Accounts/Accounts.types';
import { resolveDefaultDetailType } from './AccountDetailTypes.catalogue';
import { validateDetailTypeOrThrow } from './AccountDetailTypes.validate';

interface AccountEditingPayload {
  oldAccount: Account;
  accountDTO: { accountType: string; detailType?: string | null };
}

/**
 * Validates account detail types on the engine's account create/edit events.
 * Defaults on create are filled by the Account model's insert hook.
 */
@Injectable()
export class AccountDetailTypesSubscriber {
  @OnEvent(events.accounts.onCreating, { suppressErrors: false })
  async validateOnCreating({ accountDTO }: IAccountEventCreatingPayload) {
    validateDetailTypeOrThrow(accountDTO.detailType, accountDTO.accountType);
  }

  /**
   * The engine forbids changing the account type, so validate against the stored type.
   * The engine writes the DTO after this event, so an explicit null or "" becomes the default here.
   */
  @OnEvent(events.accounts.onEditing, { suppressErrors: false })
  async validateOnEditing({ oldAccount, accountDTO }: AccountEditingPayload) {
    if (accountDTO.detailType === null || accountDTO.detailType === '') {
      accountDTO.detailType = resolveDefaultDetailType(
        oldAccount.accountType,
        oldAccount.slug,
      );
      return;
    }
    validateDetailTypeOrThrow(accountDTO.detailType, oldAccount.accountType);
  }
}
