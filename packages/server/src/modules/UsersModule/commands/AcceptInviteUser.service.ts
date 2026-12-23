import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import * as moment from 'moment';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import {
  IAcceptInviteEventPayload,
  ICheckInviteEventPayload,
} from '../Users.types';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { events } from '@/common/events/events';
import { hashPassword } from '@/modules/Auth/Auth.utils';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';
import { UserInvite } from '../models/InviteUser.model';
import { ModelObject } from 'objection';
import { InviteUserDto } from '../dtos/InviteUser.dto';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { emailProven, isSameEmail } from '@/modules/ob/Security/emailProof';
import {
  handOverLogin,
  hasEnrolledFactor,
} from '@/modules/ob/Security/loginAccess';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';

/**
 * How the reader of the link gets in: with a new account, or by signing in. An
 * account whose email isn't proven yet needs a new password first: set here, or
 * by a password reset if the invite went to another email than it has now. With
 * a second factor on it, an administrator of the server has to help.
 */
export type InviteAcceptMode =
  | 'new_account'
  | 'join'
  | 'set_password'
  | 'confirm_email'
  | 'contact_admin';

export interface InviteCheckResponse {
  inviteToken: { email: string; token: string; createdAt: Date };
  orgName: string;
  /** The email has an account: its owner signs in and joins with it. */
  requiresSignin: boolean;
  acceptMode: InviteAcceptMode;
}

interface AcceptedInvite {
  systemUser: SystemUser;
  tenant: TenantModel;
  inviteToken: ModelObject<UserInvite>;
}

/** An acceptance that is being saved, and how to undo it in the company. */
interface Acceptance {
  trx: Knex.Transaction;
  undo?: () => Promise<void>;
}

@Injectable()
export class AcceptInviteUserService {
  private readonly logger = new Logger(AcceptInviteUserService.name);

  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(UserInvite.name)
    private readonly userInviteModel: typeof UserInvite,

    private readonly eventEmitter: EventEmitter2,
    private readonly cls: ClsService,
    private readonly suspensions: TenantSuspensionService,
    private readonly inviteAccounts: InviteAccountsService,
  ) {}

  /**
   * Accept the received invite.
   * @param {string} token
   * @param {IInviteUserInput} inviteUserInput
   * @throws {ServiceErrors}
   * @returns {Promise<void>}
   */
  public async acceptInvite(
    token: string,
    inviteUserDTO: InviteUserDto,
  ): Promise<void> {
    // Evenbooks M8c: refuse an unknown or expired token before the costly
    // password hash. The transaction below checks it again under a lock.
    await this.getInviteTokenOrThrowError(token);

    // Hash the given password.
    const hashedPassword = await hashPassword(inviteUserDTO.password);

    // Accept the invite under a single system-database transaction.
    await this.saveAcceptance(async (acceptance) => {
      const { trx } = acceptance;
      // Retrieve the invite token or throw not found error.
      const inviteToken = await this.lockInvite(token, trx);

      // Evenbooks: a link must never change an account that is in use. Its
      // owner signs in and joins instead.
      if (await this.inviteAccounts.findLogin(inviteToken, trx)) {
        throw this.signinRequired();
      }
      // Sets the invited user details after invite accepting.
      const systemUser = await this.systemUserModel
        .query(trx)
        .updateAndFetchById(inviteToken.userId, {
          firstName: inviteUserDTO.firstName,
          lastName: inviteUserDTO.lastName,
          email: inviteToken.email,
          // The row may come from another company's earlier invitation.
          tenantId: inviteToken.tenantId,
          inviteAcceptedAt: moment().format('YYYY-MM-DD'),
          password: hashedPassword,
          // The invitation was mailed to this email.
          ...emailProven(),
        });

      if (!systemUser) {
        throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
      }
      await this.addMember(inviteToken, systemUser, acceptance, inviteUserDTO);
    });
  }

  /**
   * Evenbooks: accepts the invite as the signed-in user, who must be the one
   * it was sent to. Nothing on the account itself changes.
   * @param {string} token
   * @param {number} userId - The signed-in system user.
   * @returns The company they joined.
   */
  public async joinInvite(
    token: string,
    userId: number,
  ): Promise<{ organizationId: string }> {
    return this.saveAcceptance(async (acceptance) => {
      const { trx } = acceptance;
      const inviteToken = await this.lockInvite(token, trx);
      const login = await this.inviteAccounts.findLogin(inviteToken, trx);

      if (!login || Number(login.id) !== Number(userId)) {
        throw new ServiceError(
          ERRORS.INVITE_OTHER_ACCOUNT,
          'This invitation was sent to another account.',
          null,
          HttpStatus.FORBIDDEN,
        );
      }
      // The session was checked before the lock: it may be closed since.
      await this.assertCanJoin(login, inviteToken.tenantId, trx);

      if (!login.emailProvenAt) {
        throw new ServiceError(
          ERRORS.INVITE_PASSWORD_REQUIRED,
          'Confirm the email of this account with a new password first.',
        );
      }
      const tenant = await this.addMember(inviteToken, login, acceptance);
      return { organizationId: tenant.organizationId };
    });
  }

  /**
   * Evenbooks: accepts the invite for an account whose email isn't proven
   * yet. The invite was mailed to that email, so its reader sets a new password,
   * which becomes the only way in.
   * @param {string} token
   * @param {string} password - The new password of the account.
   * @returns The company they joined.
   */
  public async claimInvite(
    token: string,
    password: string,
  ): Promise<{ organizationId: string }> {
    // Before the costly hash. Checked again below, under the locks.
    const seen = await this.getInviteTokenOrThrowError(token);
    await this.assertClaimable(seen, await this.inviteAccounts.findLogin(seen));

    const hashedPassword = await hashPassword(password);

    return this.saveAcceptance(async (acceptance) => {
      const { trx } = acceptance;
      const inviteToken = await this.lockInvite(token, trx);
      const login = await this.inviteAccounts.findLogin(inviteToken, trx);

      await this.assertClaimable(inviteToken, login, trx);
      await this.assertCanJoin(login, inviteToken.tenantId, trx);

      const claimed = await handOverLogin(
        login,
        { password: hashedPassword, googleId: null },
        trx,
      );
      const tenant = await this.addMember(inviteToken, claimed, acceptance);
      return { organizationId: tenant.organizationId };
    });
  }

  /** Evenbooks: which way in the invite offers, given the account it leads to. */
  private async acceptMode(
    invite: Pick<UserInvite, 'email'>,
    login: SystemUser | undefined,
    trx?: Knex.Transaction,
  ): Promise<InviteAcceptMode> {
    if (!login) return 'new_account';
    if (login.emailProvenAt) return 'join';
    if (await hasEnrolledFactor(login.id, trx)) return 'contact_admin';
    // Mailed to another email, the invite confirms nothing about this one.
    return isSameEmail(invite.email, login.email)
      ? 'set_password'
      : 'confirm_email';
  }

  private async assertClaimable(
    invite: Pick<UserInvite, 'email'>,
    login: SystemUser | undefined,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const mode = await this.acceptMode(invite, login, trx);

    if (mode === 'join' || mode === 'confirm_email') {
      throw this.signinRequired();
    }
    if (mode === 'contact_admin') {
      throw new ServiceError(
        ERRORS.INVITE_ADMIN_REQUIRED,
        'Contact the administrator of the server to accept this invitation.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
    if (mode === 'new_account') {
      throw new ServiceError(
        ERRORS.INVITE_TOKEN_INVALID,
        'This invitation is for a new account.',
      );
    }
  }

  private signinRequired(): ServiceError {
    return new ServiceError(
      ERRORS.INVITE_SIGNIN_REQUIRED,
      'This email already has an account. Sign in to accept the invitation.',
    );
  }

  /** The account must be open, and not in the company yet. */
  private async assertCanJoin(
    login: SystemUser,
    tenantId: number,
    trx: Knex.Transaction,
  ): Promise<void> {
    if (!login.active) {
      throw new ServiceError(
        ERRORS.INVITE_ACCOUNT_INACTIVE,
        'This account is inactive.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
    const membership = await this.userTenantModel
      .query(trx)
      .findOne({ userId: login.id, tenantId });
    if (membership) {
      throw new ServiceError(
        ERRORS.INVITE_ALREADY_MEMBER,
        'You already belong to this company.',
      );
    }
  }

  /**
   * Evenbooks: reads the invite under the locks that a cancellation takes too,
   * so one of the two sees what the other did.
   */
  private async lockInvite(
    token: string,
    trx: Knex.Transaction,
  ): Promise<ModelObject<UserInvite>> {
    const lock = ({ email, userId }: ModelObject<UserInvite>) =>
      this.inviteAccounts.lockAccounts(email, [userId], trx);

    const seen = await this.getInviteTokenOrThrowError(token, trx);
    await lock(seen);
    const invite = await this.getInviteTokenOrThrowError(token, trx);
    // It leads to a new account if the old one was deleted meanwhile.
    if (invite.userId !== seen.userId) await lock(invite);
    return invite;
  }

  /**
   * Uses up the company's invites of this person and makes them a member. The
   * company's own users table comes last: if it no longer has the person, or
   * can't be changed, nothing of this is saved.
   */
  private async addMember(
    inviteToken: ModelObject<UserInvite>,
    systemUser: SystemUser,
    acceptance: Acceptance,
    inviteUserDTO?: InviteUserDto,
  ): Promise<TenantModel> {
    const { trx } = acceptance;
    const tenant = await this.tenantModel
      .query(trx)
      .findById(inviteToken.tenantId);

    if (!tenant) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    const used = await this.inviteAccounts.deleteInvites(
      inviteToken.tenantId,
      { email: inviteToken.email, systemUserId: inviteToken.userId },
      trx,
    );
    if (!used) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Link the invited user to the tenant as a member so they can sign in.
    await this.userTenantModel.query(trx).insert({
      userId: systemUser.id,
      tenantId: inviteToken.tenantId,
      role: 'member',
    });
    const undo = await this.syncAcceptedInvite(
      { systemUser, tenant, inviteToken },
      inviteUserDTO,
    );
    acceptance.undo =
      undo && (() => this.undoUnlessMember(inviteToken, systemUser.id, undo));
    return tenant;
  }

  /**
   * The company's users table is saved before the rest. If the rest can't be
   * saved after that, the user there is put back.
   */
  private async saveAcceptance<T>(
    work: (acceptance: Acceptance) => Promise<T>,
  ): Promise<T> {
    let acceptance: Acceptance | undefined;
    try {
      return await this.inviteAccounts.transaction((trx) => {
        acceptance = { trx };
        return work(acceptance);
      });
    } catch (error) {
      try {
        await acceptance?.undo?.();
      } catch (undoError) {
        this.logger.error(
          `Cannot undo an acceptance in the company: ${undoError?.message}`,
        );
      }
      throw error;
    }
  }

  /**
   * With the accounts locked, as a removal or another acceptance may be going
   * on. A membership means that this one was saved after all, or a later one.
   */
  private undoUnlessMember(
    { email, tenantId }: ModelObject<UserInvite>,
    userId: number,
    undo: () => Promise<void>,
  ): Promise<void> {
    return this.inviteAccounts.transaction(async (trx) => {
      await this.inviteAccounts.lockAccounts(email, [userId], trx);
      const membership = await this.userTenantModel
        .query(trx)
        .findOne({ userId, tenantId });
      if (!membership) await undo();
    });
  }

  /**
   * Updates the company's own users table, in that company's context. Returns
   * how to undo that.
   */
  private async syncAcceptedInvite(
    { systemUser, tenant, inviteToken }: AcceptedInvite,
    inviteUserDTO?: InviteUserDto,
  ): Promise<(() => Promise<void>) | undefined> {
    // Set CLS values for tenant context before triggering sync events.
    this.cls.set('userId', systemUser.id);
    this.cls.set('organizationId', tenant.organizationId);

    // Triggers `onUserAcceptInvite` event.
    const payload: IAcceptInviteEventPayload = {
      inviteToken,
      user: systemUser,
      inviteUserDTO,
    };
    await this.eventEmitter.emitAsync(events.inviteUser.acceptInvite, payload);
    return payload.undo;
  }

  /**
   * Validate the given invite token.
   * @param {string} token - the given token string.
   * @throws {ServiceError}
   */
  public async checkInvite(token: string): Promise<InviteCheckResponse> {
    const inviteToken = await this.getInviteTokenOrThrowError(token);

    // Find the tenant that associated to the given token.
    const tenant = await this.tenantModel
      .query()
      .findById(inviteToken.tenantId)
      .withGraphFetched('metadata');

    if (!tenant) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Triggers `onUserCheckInvite` event.
    await this.eventEmitter.emitAsync(events.inviteUser.checkInvite, {
      inviteToken,
      tenant,
    } as ICheckInviteEventPayload);

    const login = await this.inviteAccounts.findLogin(inviteToken);

    // Explicitly convert to plain object to ensure all fields are serialized
    const result = {
      inviteToken: {
        email: inviteToken.email,
        token: inviteToken.token,
        createdAt: inviteToken.createdAt,
      },
      orgName: tenant.metadata.name,
      requiresSignin: !!login,
      acceptMode: await this.acceptMode(inviteToken, login),
    };
    return result;
  }

  /**
   * Retrieve invite model from the given token or throw error.
   * @param {string} token - Then given token string.
   * @throws {ServiceError}
   * @returns {Invite}
   */
  private getInviteTokenOrThrowError = async (
    token: string,
    trx?: Knex.Transaction,
  ): Promise<ModelObject<UserInvite>> => {
    const inviteToken = await this.userInviteModel
      .query(trx)
      .modify('notExpired')
      .findOne('token', token);

    if (!inviteToken) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Evenbooks: nobody joins a suspended company. The invite stays valid.
    await this.suspensions.assertTenantNotSuspended(inviteToken.tenantId);
    return inviteToken;
  };

  /**
   * Validate the given user email and phone number uniquine.
   * @param {IInviteUserInput} inviteUserInput
   */
  private validateUserPhoneNumberNotExists = async (
    phoneNumber: string,
  ): Promise<void> => {
    const foundUser = await SystemUser.query().findOne({ phoneNumber });

    if (foundUser) {
      throw new ServiceError(ERRORS.PHONE_NUMBER_EXISTS);
    }
  };
}
