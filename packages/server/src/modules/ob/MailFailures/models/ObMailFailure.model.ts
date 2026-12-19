import { SystemModel } from '@/modules/System/models/SystemModel';
import type { MailFailureCode } from '../MailFailures.rules';

/** Evenbooks (system DB): one email that could not be sent. */
export class ObMailFailure extends SystemModel {
  id!: number;
  errorCode!: MailFailureCode;
  smtpStatus!: number | null;
  recipientDomain!: string | null;
  createdAt!: Date;

  static get tableName() {
    return 'ob_mail_failures';
  }
}
