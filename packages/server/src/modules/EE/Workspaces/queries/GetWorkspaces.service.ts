import { Inject, Injectable } from '@nestjs/common';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { WorkspaceDto } from '../dtos/WorkspaceResponse.dto';
import { WorkspaceTransformer } from '../transformers/WorkspaceTransformer';
import { S3_CLIENT } from '@/modules/S3/S3.module';
import { WorkspacesFinancialsService } from './WorkspacesFinancials.service';
import { OrgFinancialTotalsMap } from '@/modules/Analytics/Analytics.constants';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';

@Injectable()
export class GetWorkspacesService {
  constructor(
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(S3_CLIENT)
    private readonly s3Client: S3Client,

    private readonly configService: ConfigService,

    private readonly workspacesFinancials: WorkspacesFinancialsService,

    private readonly suspensions: TenantSuspensionService,

    private readonly memberAccess: MemberAccessService,
  ) {}

  /**
   * Generates a presigned URL for the given S3 key.
   */
  private async getPresignedUrl(key: string): Promise<string> {
    const config = this.configService.get('s3');
    const command = new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
    });
    return getSignedUrl(this.s3Client, command, { expiresIn: 300 });
  }

  /**
   * Returns all workspaces (organizations) the given user belongs to,
   * including their metadata, build status, and financial data.
   * @param includeInactive - Whether to include inactive workspaces (default: false)
   * @param currentOrganizationId - Current org ID to sort first (only when includeInactive is false)
   */
  async getWorkspaces(
    userId: number,
    includeInactive: boolean = false,
    currentOrganizationId?: string,
  ): Promise<WorkspaceDto[]> {
    const memberships = await this.userTenantModel
      .query()
      .where('userId', userId)
      .withGraphFetched('tenant.metadata');

    // Get user's default tenant ID
    const user = await this.systemUserModel
      .query()
      .select('defaultTenantId')
      .where('id', userId)
      .first();

    const defaultTenantId = user?.defaultTenantId;

    // Evenbooks: a suspended company is listed, but nothing of it is read.
    const suspended = await this.suspensions.findSuspendedIds(
      memberships.map((membership) => Number(membership.tenantId)),
    );
    const open = memberships.filter(
      (membership) => !suspended.has(Number(membership.tenantId)),
    );
    // The same for a company that deactivated the user, or can't tell.
    const access = await this.memberAccess.readAccess(
      userId,
      open.flatMap(({ tenant }) => tenant ?? []),
    );
    const readable = open.filter(({ tenantId }) =>
      access.active.has(Number(tenantId)),
    );

    // Generate presigned URLs for workspace logos
    const logoUris: Record<string, string> = {};
    const logoPromises = readable
      .filter((m) => m.tenant?.metadata?.logoKey)
      .map(async (membership) => {
        const logoKey = membership.tenant.metadata.logoKey;
        const orgId = membership.tenant.organizationId;
        try {
          const logoUri = await this.getPresignedUrl(logoKey);
          logoUris[orgId] = logoUri;
        } catch {
          // If presigned URL generation fails, skip this logo
        }
      });

    await Promise.all(logoPromises);

    // Compute the financial totals (assets/liabilities) of the ready organizations.
    const financialTotals = await this.getFinancialTotals(readable);

    // Evenbooks: listing a user's companies must work with no company selected
    // (fresh sign-in, company switcher), so the transformer runs without the
    // tenant context. It reads only the options and each membership's tenant.
    const transformer = new WorkspaceTransformer();
    transformer.setOptions({
      defaultTenantId,
      includeInactive,
      currentOrganizationId,
      logoUris,
      financialTotals,
      suspendedTenantIds: suspended,
      deactivatedTenantIds: access.inactive,
    });
    return transformer.work(memberships) as WorkspaceDto[];
  }

  /**
   * Computes the financial totals of the ready organizations.
   * @param {UserTenant[]} memberships
   * @returns {Promise<OrgFinancialTotalsMap>}
   */
  private async getFinancialTotals(
    memberships: UserTenant[],
  ): Promise<OrgFinancialTotalsMap> {
    const organizationIds = memberships
      .map((membership) => membership.tenant)
      .filter(
        (tenant) =>
          tenant &&
          tenant.isReady &&
          !tenant.isBuildRunning &&
          !tenant.isDeleting &&
          tenant.isActive,
      )
      .map((tenant) => tenant.organizationId);

    if (organizationIds.length === 0) {
      return new Map();
    }
    return this.workspacesFinancials.getTotals(organizationIds);
  }
}
