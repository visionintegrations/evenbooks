import { Inject, Injectable } from '@nestjs/common';
import { ApiKeyModel } from '../models/ApiKey.model';
import { ClsService } from 'nestjs-cls';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { apiKeyRefusal } from '@/modules/ob/Security/apiKeyAccess';
import { AuthApiKeyPrefix } from '../Auth.constants';
import { hashApiKey } from '../Auth.utils';
import { SESSION_VALID_AFTER } from '@/modules/ob/Security/checkedLogin';

@Injectable()
export class AuthApiKeyAuthorizeService {
  constructor(
    private readonly clsService: ClsService,

    @Inject(ApiKeyModel.name)
    private readonly apikeyModel: typeof ApiKeyModel,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
  ) {}

  /**
   * Authenticate using the given api key.
   */
  async authorize(apiKey: string): Promise<boolean> {
    if (!apiKey || !apiKey.startsWith(AuthApiKeyPrefix)) {
      return false;
    }
    const apiKeyRecord = await this.apikeyModel
      .query()
      .findOne({ keyHash: hashApiKey(apiKey) });

    if (!apiKeyRecord) {
      return false;
    }
    if (apiKeyRecord.revoked) {
      return false;
    }
    if (
      apiKeyRecord.expiresAt &&
      new Date(apiKeyRecord.expiresAt) < new Date()
    ) {
      return false;
    }
    const tenant = await this.tenantModel
      .query()
      .findById(apiKeyRecord.tenantId);

    if (!tenant) return false;

    // Evenbooks M8c: the key acts as its user, so it follows the user's
    // status and company membership. "Sign out everywhere" and a password
    // reset revoke the user's keys outright (ob/Security/apiKeyAccess.ts).
    const [user, membership] = await Promise.all([
      this.systemUserModel
        .query()
        .findById(apiKeyRecord.userId)
        // Of the time the key was still valid: a reset ends the keys too.
        .whereExists(
          this.apikeyModel
            .query()
            .where('id', apiKeyRecord.id)
            .whereNull('revokedAt'),
        )
        .select('id', 'active', 'tokensValidAfter'),
      this.userTenantModel
        .query()
        .findOne({ userId: apiKeyRecord.userId, tenantId: tenant.id }),
    ]);
    if (apiKeyRefusal(user, !!membership)) {
      return false;
    }

    this.clsService.set('organizationId', tenant.organizationId);
    this.clsService.set('userId', apiKeyRecord.userId);
    this.clsService.set(SESSION_VALID_AFTER, user.tokensValidAfter);

    return true;
  }
}
