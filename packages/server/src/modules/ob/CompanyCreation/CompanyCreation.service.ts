import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isEmpty } from 'class-validator';
import { Knex } from 'knex';
import { ERRORS } from '@/modules/Auth/Auth.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ObSystemSetting } from './models/ObSystemSetting.model';

export type CompanyCreationSetting = 'open' | 'closed';

export const COMPANY_CREATION_SETTING = 'company_creation';

export const COMPANY_CREATION_ERRORS = {
  CLOSED: 'COMPANY_CREATION_CLOSED',
  UNAVAILABLE: 'COMPANY_CREATION_UNAVAILABLE',
};

export interface CompanyCreationState {
  /** What applies now. */
  state: CompanyCreationSetting;
  /** What the system admin chose; `unknown` when it can't be read. */
  setting: CompanyCreationSetting | 'unknown';
  /** `SIGNUP_DISABLED=true`: closed, whatever the setting says. */
  forcedByEnv: boolean;
  /** While closed, some emails are still let in (`SIGNUP_ALLOWED_*`). */
  hasExceptions: boolean;
}

interface SignupRestrictions {
  disabled?: boolean;
  allowedEmails?: string[];
  allowedDomains?: string[];
}

export const isCompanyCreationSetting = (
  value: unknown,
): value is CompanyCreationSetting => value === 'open' || value === 'closed';

/**
 * Whether new companies may be created on this installation. The one check
 * behind every way to create one: sign-up, Google sign-up and adding a company.
 * Accepting an invitation creates no company and does not ask. See
 * docs/evenbooks/SYSTEM_ADMIN.md.
 */
@Injectable()
export class CompanyCreationService {
  private readonly logger = new Logger(CompanyCreationService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(ObSystemSetting.name)
    private readonly settingModel: typeof ObSystemSetting,
  ) {}

  /** Refuses a sign-up, with the sign-up error codes. */
  async assertSignupAllowed(email: string): Promise<void> {
    const answer = await this.check(email);

    if (answer === 'not_listed') {
      throw new ServiceError(
        ERRORS.SIGNUP_RESTRICTED_NOT_ALLOWED,
        'The given email address format is not allowed to signup.',
      );
    }
    if (answer === 'closed') {
      throw new ServiceError(
        ERRORS.SIGNUP_RESTRICTED,
        'The sign-up is disabled',
      );
    }
  }

  /** Refuses a further company for a user who already has an account. */
  async assertCompanyAllowed(email: string): Promise<void> {
    if ((await this.check(email)) !== 'allowed') {
      throw new ServiceError(
        COMPANY_CREATION_ERRORS.CLOSED,
        'New companies cannot be created on this server right now.',
        undefined,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /** The state for display. Never throws: closed when it can't be read. */
  async getState(): Promise<CompanyCreationState> {
    let setting: CompanyCreationState['setting'] = 'unknown';
    try {
      setting = await this.readSetting();
    } catch (error) {
      this.logReadError(error);
    }
    return this.describe(setting);
  }

  /** What applies when the setting is `setting`. */
  describe(setting: CompanyCreationState['setting']): CompanyCreationState {
    const restrictions = this.restrictions();
    const forcedByEnv = this.isForcedByEnv();

    return {
      state: !forcedByEnv && setting === 'open' ? 'open' : 'closed',
      setting,
      forcedByEnv,
      hasExceptions:
        !!restrictions.allowedEmails?.length ||
        !!restrictions.allowedDomains?.length,
    };
  }

  isForcedByEnv(): boolean {
    return !!this.restrictions().disabled;
  }

  /** Stores the choice, inside the caller's transaction. */
  async store(
    setting: CompanyCreationSetting,
    userId: number,
    trx: Knex.Transaction,
  ): Promise<void> {
    await this.settingModel
      .query(trx)
      .insert({
        name: COMPANY_CREATION_SETTING,
        value: setting,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .onConflict('name')
      .merge(['value', 'updatedBy', 'updatedAt']);
  }

  private async check(
    email: string,
  ): Promise<'allowed' | 'closed' | 'not_listed'> {
    if (!this.isForcedByEnv() && (await this.readOrRefuse()) === 'open') {
      return 'allowed';
    }
    const { allowedEmails, allowedDomains } = this.restrictions();

    if (isEmpty(allowedEmails) && isEmpty(allowedDomains)) {
      return 'closed';
    }
    const domain = email.split('@').pop();

    return allowedEmails?.includes(email) || allowedDomains?.includes(domain)
      ? 'allowed'
      : 'not_listed';
  }

  private async readOrRefuse(): Promise<CompanyCreationSetting> {
    try {
      return await this.readSetting();
    } catch (error) {
      this.logReadError(error);
      throw new ServiceError(
        COMPANY_CREATION_ERRORS.UNAVAILABLE,
        'New companies cannot be created right now. Try again later.',
        undefined,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /** Open when it was never set. Throws when it can't be read or understood. */
  private async readSetting(): Promise<CompanyCreationSetting> {
    const row = await this.settingModel
      .query()
      .findOne({ name: COMPANY_CREATION_SETTING });

    if (!row) {
      return 'open';
    }
    if (!isCompanyCreationSetting(row.value)) {
      throw new Error('the stored value is not valid');
    }
    return row.value;
  }

  private restrictions(): SignupRestrictions {
    return this.config.get<SignupRestrictions>('signupRestrictions') ?? {};
  }

  private logReadError(error: unknown) {
    this.logger.error(
      `Could not read the company creation setting: ${(error as Error)?.message}`,
    );
  }
}
