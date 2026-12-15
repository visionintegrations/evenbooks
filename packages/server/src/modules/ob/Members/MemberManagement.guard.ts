import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { snakeToCamel } from '@/common/interceptors/serialize.interceptor';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import { Role } from '@/modules/Roles/models/Role.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { companyRole } from '../common/member-rank';
import {
  decideMemberAction,
  MemberFacts,
  memberActionFor,
  OB_MEMBERS_ERRORS,
  parseRouteId,
  refuse,
} from './Members.rules';

/**
 * Evenbooks M8 P5a (E1, E3, E4): managing the company's users, invites and
 * roles is Admin-only (`manage all`), with self, owner and built-in role
 * protections. Applied with one decorator line on the upstream
 * `UsersController`, `UsersInviteController` and `RolesController`; reads stay
 * open. See docs/evenbooks/design/m8-p5-users-profile.md.
 *
 * Every dependency is a global provider, so the guard resolves inside the
 * upstream modules without importing an Evenbooks module.
 */
@Injectable()
export class MemberManagementGuard implements CanActivate {
  constructor(
    private readonly cls: ClsService,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    @Inject(Role.name)
    private readonly roleModel: TenantModelProxy<typeof Role>,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const action = memberActionFor(
      context.getClass()?.name,
      context.getHandler()?.name,
      request.method,
      request.params ?? {},
    );
    if (action.kind === 'open') {
      return true;
    }
    const userId = Number(this.cls.get('userId'));
    const organizationId = this.cls.get<string>('organizationId');
    const tenant = organizationId
      ? await this.tenantModel.query().findOne({ organizationId })
      : undefined;
    // The owner and rank rules need the company; without it, refuse.
    if (!tenant) {
      const refusal = refuse(
        OB_MEMBERS_ERRORS.COMPANY_UNKNOWN,
        HttpStatus.FORBIDDEN,
      );
      throw new ServiceError(
        refusal.code,
        refusal.message,
        null,
        refusal.status,
      );
    }

    const actor = await this.tenantUserModel()
      .query()
      .findOne('systemUserId', userId)
      .withGraphFetched('role.permissions');
    const actorIsAdmin =
      !!actor?.role && getAbilityForRole(actor.role).can('manage', 'all');

    const facts: MemberFacts = {
      actorIsAdmin,
      actorRole: await companyRole(userId, tenant.id, this.userTenantModel),
    };

    if (
      action.kind === 'user.edit' ||
      action.kind === 'user.delete' ||
      action.kind === 'user.inactivate'
    ) {
      // A malformed id is refused by decideMemberAction (MEMBERS_ID_INVALID);
      // a missing user by USER_NOT_FOUND. Neither falls through to the engine.
      const target = Number.isSafeInteger(action.targetId)
        ? await this.tenantUserModel()
            .query()
            .findById(action.targetId)
            .withGraphFetched('role')
        : undefined;
      if (target) {
        const isAdmin = target.role?.slug === 'admin';
        facts.target = {
          isSelf:
            !!target.systemUserId && Number(target.systemUserId) === userId,
          companyRole: await companyRole(
            target.systemUserId,
            tenant.id,
            this.userTenantModel,
          ),
          inviteAccepted: !!target.inviteAcceptedAt,
          roleId: Number(target.roleId),
          email: target.email,
          isAdmin,
          otherActiveAdmins: isAdmin
            ? await this.otherActiveAdmins(Number(target.id))
            : undefined,
        };
      }
      if (action.kind === 'user.edit') {
        // Guards run before the body is camel-cased by SerializeInterceptor.
        const body = snakeToCamel(request.body ?? {});
        const roleId =
          body.roleId !== undefined && body.roleId !== null
            ? parseRouteId(body.roleId)
            : undefined;
        const newRole =
          roleId !== undefined && Number.isSafeInteger(roleId)
            ? await this.roleModel().query().findById(roleId)
            : undefined;
        facts.edit = {
          roleId,
          email: typeof body.email === 'string' ? body.email : undefined,
          newRoleIsAdmin: newRole?.slug === 'admin',
        };
      }
    }
    if (action.kind === 'role.edit' && actorIsAdmin) {
      const role = Number.isSafeInteger(action.roleId)
        ? await this.roleModel().query().findById(action.roleId)
        : undefined;
      facts.roleFound = !!role;
      facts.rolePredefined = !!role?.predefined;
    }

    const refusal = decideMemberAction(action, facts);
    if (refusal) {
      throw new ServiceError(
        refusal.code,
        refusal.message,
        null,
        refusal.status,
      );
    }
    return true;
  }

  /** Active, accepted users with the built-in Admin role, other than one. */
  private async otherActiveAdmins(exceptTenantUserId: number) {
    const rows = await this.tenantUserModel()
      .query()
      .joinRelated('role')
      .where('role.slug', 'admin')
      .where('users.active', true)
      .whereNotNull('users.invite_accepted_at')
      .whereNot('users.id', exceptTenantUserId)
      .select('users.id');
    return rows.length;
  }
}
