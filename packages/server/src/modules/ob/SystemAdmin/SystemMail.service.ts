import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AppNameService,
  DEFAULT_APP_NAME,
} from '@/modules/ob/AppName/AppName.service';
import { escapeHtml } from '@/modules/ob/ReportSchedules/emailBody';
import { Mail } from '@/modules/Mail/Mail';
import {
  addressDomain,
  describeMailError,
  MailFailureCode,
} from '@/modules/ob/MailFailures/MailFailures.rules';
import { MailFailuresService } from '@/modules/ob/MailFailures/MailFailures.service';
import {
  SystemAdminActor,
  SystemAdminAuditService,
} from './SystemAdminAudit.service';
import {
  SystemAdminWriteRefused,
  SystemAdminWriteService,
} from './SystemAdminWrite.service';
import { SystemMailTestLimiter } from './SystemMailTestLimiter.service';

const SHOWN_FAILURES = 50;

/** Makes the transport a test message goes through. Replaced in tests. */
export const MAIL_TEST_TRANSPORT_FACTORY = 'OB_MAIL_TEST_TRANSPORT_FACTORY';

export interface MailTestTransport {
  sendMail(options: unknown): Promise<unknown>;
  close(): void;
}

export type MailTestTransportFactory = (
  options: Record<string, unknown>,
) => MailTestTransport;

/** Each step of the SMTP conversation, in ms. The whole test has its own cap. */
export const MAIL_TEST_STEP_TIMEOUT_MS = 8_000;

/** How long the admin waits; the mail server's own limits are minutes. */
export const MAIL_TEST_TIMEOUT_MS = 20_000;

export interface SystemMail {
  configured: boolean;
  host: string | null;
  port: number | null;
  secure: boolean;
  /** Not the address: it is often the user name of the mail account too. */
  fromDomain: string | null;
  failures: {
    failedAt: Date;
    errorCode: MailFailureCode;
    smtpStatus: number | null;
    recipientDomain: string | null;
  }[];
}

const FAILURE_MESSAGES: Record<MailFailureCode, string> = {
  MAIL_LOGIN_FAILED: 'The mail server refused the user name or password.',
  MAIL_CONNECTION_FAILED: 'Could not connect to the mail server.',
  MAIL_TIMED_OUT:
    'The mail server did not answer in time. The message may still arrive.',
  MAIL_TLS_FAILED: 'Could not set up a secure connection to the mail server.',
  MAIL_ADDRESS_REFUSED: 'The mail server refused the sender or the recipient.',
  MAIL_MESSAGE_REFUSED: 'The mail server refused the message.',
  MAIL_FAILED: 'The message could not be sent.',
};

/** How this installation sends email, the last failures, and a test. */
@Injectable()
export class SystemMailService {
  constructor(
    private readonly config: ConfigService,
    @Inject(MAIL_TEST_TRANSPORT_FACTORY)
    private readonly createTransport: MailTestTransportFactory,
    private readonly failures: MailFailuresService,
    private readonly limiter: SystemMailTestLimiter,
    private readonly writes: SystemAdminWriteService,
    private readonly audit: SystemAdminAuditService,
    @Optional() private readonly appNameService?: AppNameService,
  ) {}

  async get(): Promise<SystemMail> {
    const failures = await this.failures.findLast(SHOWN_FAILURES);

    return {
      configured: this.isConfigured(),
      host: this.config.get('mail.host') || null,
      port: this.config.get('mail.port') || null,
      secure: this.config.get('mail.secure') === true,
      fromDomain: addressDomain(this.config.get('mail.from.address')),
      failures: failures.map((row) => ({
        failedAt: row.createdAt,
        errorCode: row.errorCode,
        smtpStatus: row.smtpStatus,
        recipientDomain: row.recipientDomain,
      })),
    };
  }

  /**
   * Sends a test message to the admin's own address. Recorded before it is
   * sent; a send that fails is recorded a second time, with its code.
   */
  async sendTest(actor: SystemAdminActor): Promise<{ sent: true }> {
    const entry = {
      action: 'mail.test',
      target: null,
      reason: 'Test message to the own address',
    };
    const refusal = await this.findTestRefusal(actor);
    await this.writes.run(actor, entry, async () => {
      if (refusal) throw refusal;
    });

    const appName = (await this.appNameService?.get()) ?? DEFAULT_APP_NAME;
    const mail = new Mail()
      .setTo(actor.email)
      .setSubject(`${appName} test message`)
      .setContent(
        `<p>This is a test message from your ${escapeHtml(appName)} server. Email works.</p>`,
      );
    // Its own transport: short timeouts, and closed when the test is over, so
    // a silent mail server does not hold a connection of the shared one.
    const transport = this.createTransport(this.transportOptions());
    try {
      await withTimeout(
        transport.sendMail(mail.mailOptions),
        MAIL_TEST_TIMEOUT_MS,
      );
    } catch (error) {
      void this.failures.record(error, actor.email);
      const { errorCode } = describeMailError(error);
      await this.audit.recordRefusedWrite(actor, entry, errorCode);
      // Not 502 or 504: proxies replace those answers with their own page.
      throw new SystemAdminWriteRefused(
        errorCode,
        FAILURE_MESSAGES[errorCode],
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    } finally {
      transport.close();
    }
    return { sent: true };
  }

  private transportOptions(): Record<string, unknown> {
    const username = this.config.get('mail.username');
    return {
      host: this.config.get('mail.host'),
      port: this.config.get('mail.port'),
      secure: this.config.get('mail.secure'),
      connectionTimeout: MAIL_TEST_STEP_TIMEOUT_MS,
      greetingTimeout: MAIL_TEST_STEP_TIMEOUT_MS,
      socketTimeout: MAIL_TEST_STEP_TIMEOUT_MS,
      ...(username
        ? { auth: { user: username, pass: this.config.get('mail.password') } }
        : {}),
    };
  }

  private isConfigured(): boolean {
    return !!this.config.get('mail.host');
  }

  private async findTestRefusal({
    userId,
  }: SystemAdminActor): Promise<SystemAdminWriteRefused | null> {
    if (!this.isConfigured()) {
      return new SystemAdminWriteRefused(
        'MAIL_NOT_CONFIGURED',
        'Email is not set up on this server.',
        HttpStatus.CONFLICT,
      );
    }
    const verdict = await this.limiter.consume(userId);
    if (verdict === 'limited') {
      return new SystemAdminWriteRefused(
        'TOO_MANY_TESTS',
        'You have sent several test messages. Try again in 10 minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (verdict === 'error') {
      return new SystemAdminWriteRefused(
        'LIMIT_UNAVAILABLE',
        'Test messages are not available right now. Try again later.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return null;
  }
}

/** Rejects like a mail server that does not answer. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' })),
      ms,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
