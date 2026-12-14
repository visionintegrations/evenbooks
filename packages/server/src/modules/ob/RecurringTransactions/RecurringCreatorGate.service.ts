import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { RecurringTxnType } from './RecurringTransactions.types';
import { TXN_ENGINE } from './TxnEngineBindings';

/**
 * Decides whether a template may still generate. The scheduler runs as the organization owner, so
 * the permission that counts is the template creator's: a removed, inactive or demoted creator stops it.
 */
export interface CreatorGate {
  /** null when the creator may still create this type; otherwise the reason to pause. */
  denyReason(template: ObRecurringTemplate): Promise<string | null>;
}
export const CREATOR_GATE = Symbol('ObRecurringCreatorGate');

export const CREATOR_NOT_AUTHORISED = 'CREATOR_NOT_AUTHORISED';

export const creatorDenied = (why: string): string =>
  `${CREATOR_NOT_AUTHORISED}: ${why} Resume it as an authorised user to take it over.`;

/** Evenbooks B4: the creator check, rebuilt from the tenant user and role on every scan. */
@Injectable()
export class RecurringCreatorGate implements CreatorGate {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
  ) {}

  async denyReason(template: ObRecurringTemplate): Promise<string | null> {
    const subject = TXN_ENGINE[template.txnType as RecurringTxnType]?.subject;
    if (!template.createdBy) {
      return creatorDenied('The template has no recorded creator.');
    }
    const user = await this.tenantUserModel()
      .query()
      .findOne('systemUserId', template.createdBy)
      .withGraphFetched('role.permissions');
    if (!user || !user.active || !user.inviteAcceptedAt || !user.role) {
      return creatorDenied(
        'The user who created this template is no longer an active member.',
      );
    }
    const ability = getAbilityForRole(user.role);
    if (!subject || !ability.can('Create', subject)) {
      return creatorDenied(
        `The user who created this template no longer has permission to create ${subject ?? template.txnType}.`,
      );
    }
    return null;
  }
}
