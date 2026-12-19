import { Injectable, Optional } from '@nestjs/common';
import { SystemUser } from '../System/models/SystemUser';
import { ModelObject } from 'objection';
import { ConfigService } from '@nestjs/config';
import { Mail } from '../Mail/Mail';
import { MailTransporter } from '../Mail/MailTransporter.service';
import {
  AppNameService,
  DEFAULT_APP_NAME,
} from '../ob/AppName/AppName.service';

@Injectable()
export class AuthenticationMailMesssages {
  constructor(
    private readonly configService: ConfigService,
    private readonly mailTransporter: MailTransporter,
    @Optional() private readonly appNameService?: AppNameService,
  ) {}

  /** The program's display name; the default when it can't be read. */
  private appName(): Promise<string> {
    return this.appNameService?.get() ?? Promise.resolve(DEFAULT_APP_NAME);
  }

  /**
   * Sends reset password message.
   * @param {ISystemUser} user - The system user.
   * @param {string} token - Reset password token.
   * @returns {Mail}
   */
  resetPasswordMessage(
    user: ModelObject<SystemUser>,
    token: string,
    appName: string = DEFAULT_APP_NAME,
  ) {
    const baseURL = this.configService.get('app.baseUrl');

    return new Mail()
      .setSubject(`${appName} - Password Reset`)
      .setView('mail/ResetPassword.html')
      .setTo(user.email)
      .setData({
        resetPasswordUrl: `${baseURL}/auth/reset_password/${token}`,
        appName,
        first_name: user.firstName,
        last_name: user.lastName,
      });
  }

  async sendResetPasswordMail(user: ModelObject<SystemUser>, token: string) {
    const mail = this.resetPasswordMessage(user, token, await this.appName());

    return this.mailTransporter.send(mail);
  }

  /**
   * Sends signup verification mail.
   * @param {string} email - Email address
   * @param {string} fullName - User name.
   * @param {string} token - Verification token.
   * @returns {Mail}
   */
  signupVerificationMail(
    email: string,
    fullName: string,
    token: string,
    appName: string = DEFAULT_APP_NAME,
  ) {
    const baseURL = this.configService.get('app.baseUrl');
    // Evenbooks: encoded, so an address with `+` or `&` survives the link.
    const query = `token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
    const verifyUrl = `${baseURL}/auth/email_confirmation?${query}`;

    return new Mail()
      .setSubject(`${appName} - Verify your email`)
      .setView('mail/SignupVerifyEmail.html')
      .setTo(email)
      .setData({ verifyUrl, fullName, appName });
  }

  async sendSignupVerificationMail(
    email: string,
    fullName: string,
    token: string,
  ) {
    const mail = this.signupVerificationMail(
      email,
      fullName,
      token,
      await this.appName(),
    );
    return this.mailTransporter.send(mail);
  }
}
