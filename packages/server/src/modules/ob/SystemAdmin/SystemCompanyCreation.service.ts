import { HttpStatus, Injectable } from '@nestjs/common';
import {
  CompanyCreationService,
  CompanyCreationState,
  isCompanyCreationSetting,
} from '@/modules/ob/CompanyCreation/CompanyCreation.service';
import { SystemAdminActor } from './SystemAdminAudit.service';
import {
  SystemAdminWriteRefused,
  SystemAdminWriteService,
} from './SystemAdminWrite.service';

/** The system admin's switch for creating companies. */
@Injectable()
export class SystemCompanyCreationService {
  constructor(
    private readonly companyCreation: CompanyCreationService,
    private readonly writes: SystemAdminWriteService,
  ) {}

  get(): Promise<CompanyCreationState> {
    return this.companyCreation.getState();
  }

  /** `body` is checked here, not by a DTO, so a refusal is recorded. */
  set(actor: SystemAdminActor, body: unknown): Promise<CompanyCreationState> {
    const { state, reason } = (body ?? {}) as Record<string, unknown>;

    return this.writes.run(
      actor,
      { action: 'company_creation.set', target: state, reason },
      async (trx) => {
        if (!isCompanyCreationSetting(state)) {
          throw new SystemAdminWriteRefused(
            'STATE_INVALID',
            'The state must be open or closed.',
          );
        }
        if (state === 'open' && this.companyCreation.isForcedByEnv()) {
          throw new SystemAdminWriteRefused(
            'FORCED_BY_ENV',
            'SIGNUP_DISABLED=true in the server settings keeps company creation closed.',
            HttpStatus.CONFLICT,
          );
        }
        await this.companyCreation.store(state, actor.userId, trx);
        return this.companyCreation.describe(state);
      },
    );
  }
}
