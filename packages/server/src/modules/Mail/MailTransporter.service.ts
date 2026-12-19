import { Transporter } from 'nodemailer';
import { Mail } from './Mail';
import { Inject, Injectable } from '@nestjs/common';
import { MAIL_TRANSPORTER_PROVIDER } from './Mail.constants';

/** Told about an email, or a recipient of it, that the mail server did not take. */
export type MailFailureListener = (error: unknown, to: unknown) => void;

@Injectable()
export class MailTransporter {
  private readonly failureListeners: MailFailureListener[] = [];

  constructor(
    @Inject(MAIL_TRANSPORTER_PROVIDER)
    private readonly transporter: Transporter,
  ) {}

  /** Evenbooks: listeners can't change or delay the result of `send`. */
  onFailure(listener: MailFailureListener) {
    this.failureListeners.push(listener);
  }

  send(mail: Mail) {
    const sent = this.transporter.sendMail(mail.mailOptions);

    void Promise.resolve(sent).then(
      (info) => {
        // Accepted for some recipients and refused for others.
        const refused = info?.rejectedErrors?.[0];
        if (refused) this.reportFailure(refused, info.rejected);
      },
      (error) => this.reportFailure(error, error?.rejected ?? mail.to),
    );
    return sent;
  }

  private reportFailure(error: unknown, to: unknown) {
    for (const listener of this.failureListeners) {
      try {
        listener(error, to);
      } catch {
        // Not the sender's problem.
      }
    }
  }
}
