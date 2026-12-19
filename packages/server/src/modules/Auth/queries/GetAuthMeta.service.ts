import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CompanyCreationService } from '@/modules/ob/CompanyCreation/CompanyCreation.service';
import { IAuthGetMetaPOJO } from '../Auth.interfaces';

@Injectable()
export class GetAuthMetaService {
  constructor(
    private readonly configService: ConfigService,
    private readonly companyCreation: CompanyCreationService,
  ) {}

  /**
   * Retrieves the authentication meta for SPA.
   * @returns {Promise<IAuthGetMetaPOJO>}
   */
  public async getAuthMeta(): Promise<IAuthGetMetaPOJO> {
    const { state, setting, hasExceptions } =
      await this.companyCreation.getState();

    return {
      signupDisabled: state === 'closed',
      // Only whether there are any, never which. No when the setting is unreadable.
      signupHasExceptions:
        state === 'closed' && setting !== 'unknown' && hasExceptions,
      googleEnabled: this.configService.get<boolean>('google.enabled') ?? false,
    };
  }
}
