import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModelObject } from 'objection';
import { Mail } from '@/modules/Mail/Mail';
import { MailTransporter } from '@/modules/Mail/MailTransporter.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { UserInvite } from '../models/InviteUser.model';
import {
  AppNameService,
  DEFAULT_APP_NAME,
} from '@/modules/ob/AppName/AppName.service';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';

@Injectable()
export class SendInviteUsersMailMessage {
  constructor(
    private readonly mailTransporter: MailTransporter,
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,
    @Optional() private readonly appNameService?: AppNameService,
  ) {}

  /**
   * Sends invite mail to the given email.
   * @param {ModelObject<TenantUser>} user
   * @param {ModelObject<UserInvite>} invite
   */
  async sendInviteMail(
    fromUser: ModelObject<TenantUser>,
    invite: ModelObject<UserInvite>,
  ) {
    const tenant = await this.tenancyContext.getTenant(true);
    const appName = (await this.appNameService?.get()) ?? DEFAULT_APP_NAME;
    const baseURL = this.configService.get('app.baseUrl');

    const mail = new Mail()
      .setSubject(`${fromUser.firstName} has invited you to join ${appName}`)
      .setView('mail/UserInvite.html')
      .setTo(invite.email)
      .setData({
        appName,
        acceptUrl: `${baseURL}/auth/invite/${invite.token}/accept`,
        fullName: `${fromUser.firstName} ${fromUser.lastName}`,
        firstName: fromUser.firstName,
        lastName: fromUser.lastName,
        email: fromUser.email,
        organizationName: tenant.metadata.name,
      });
    // Evenbooks: await the send so an SMTP failure (e.g. ECONNREFUSED) rejects
    // into the BullMQ job (which logs and fails it) instead of becoming an
    // unhandled promise rejection that crashes the API process.
    await this.mailTransporter.send(mail);
  }
}
