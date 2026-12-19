import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CompanyCreationService } from '@/modules/ob/CompanyCreation/CompanyCreation.service';
import { AppNameService } from '@/modules/ob/AppName/AppName.service';
import { IAuthGetMetaPOJO } from '../Auth.interfaces';

@Injectable()
export class GetAuthMetaService {
  constructor(
    private readonly configService: ConfigService,
    private readonly companyCreation: CompanyCreationService,
    private readonly appNameService: AppNameService,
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
      // Never throws: the default when the setting can't be read.
      appName: await this.appNameService.get(),
      googleEnabled: this.configService.get<boolean>('google.enabled') ?? false,
    };
  }
}
