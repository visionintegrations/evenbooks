import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { purgeUserAbility } from '@/modules/Roles/TenantAbilities';
import {
  LOGIN_ACCESS_CHANGED_EVENT,
  LoginAccessChangedPayload,
} from '@/modules/ob/Security/Security.constants';
import { Company } from './CompanyMembers.service';

/** What is left to do once a change to somebody's access is committed. */
@Injectable()
export class AccessEndedService {
  private readonly logger = new Logger(AccessEndedService.name);

  constructor(private readonly eventEmitter: EventEmitter2) {}

  /**
   * Forgets the cached permissions of the person in these companies and drops
   * their open dashboards; one that still has access connects again. Never
   * throws: the change is made.
   */
  afterCommit(userId: number, companies: Company[]): void {
    for (const { organizationId } of companies) {
      purgeUserAbility(organizationId, userId);
    }
    const payload: LoginAccessChangedPayload = { userId };
    try {
      this.eventEmitter.emit(LOGIN_ACCESS_CHANGED_EVENT, payload);
    } catch (error) {
      this.logger.error(
        `Could not drop the dashboards of user ${userId}: ${(error as Error)?.message}`,
      );
    }
  }
}
