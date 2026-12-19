export type MailFailureCode =
  | 'MAIL_LOGIN_FAILED'
  | 'MAIL_CONNECTION_FAILED'
  | 'MAIL_TIMED_OUT'
  | 'MAIL_TLS_FAILED'
  | 'MAIL_ADDRESS_REFUSED'
  | 'MAIL_MESSAGE_REFUSED'
  | 'MAIL_FAILED';

/** What is known about a failure without the mail server's own text. */
export interface MailFailure {
  errorCode: MailFailureCode;
  smtpStatus: number | null;
}

/** Codes of nodemailer and of the operating system. */
const CODES: ReadonlyMap<unknown, MailFailureCode> = new Map<
  unknown,
  MailFailureCode
>([
  ['EAUTH', 'MAIL_LOGIN_FAILED'],
  ['ECONNECTION', 'MAIL_CONNECTION_FAILED'],
  ['ESOCKET', 'MAIL_CONNECTION_FAILED'],
  ['EDNS', 'MAIL_CONNECTION_FAILED'],
  ['EPROTOCOL', 'MAIL_CONNECTION_FAILED'],
  ['ECONNREFUSED', 'MAIL_CONNECTION_FAILED'],
  ['ECONNRESET', 'MAIL_CONNECTION_FAILED'],
  ['ENOTFOUND', 'MAIL_CONNECTION_FAILED'],
  ['ETIMEDOUT', 'MAIL_TIMED_OUT'],
  ['ETLS', 'MAIL_TLS_FAILED'],
  ['EENVELOPE', 'MAIL_ADDRESS_REFUSED'],
  ['EMESSAGE', 'MAIL_MESSAGE_REFUSED'],
]);

/**
 * The failure as a short code. The text of the error is never used: mail
 * servers put addresses and other details in it.
 */
export function describeMailError(error: unknown): MailFailure {
  const { code, responseCode } = (error ?? {}) as Record<string, unknown>;
  const isSmtpStatus =
    Number.isInteger(responseCode) &&
    (responseCode as number) >= 200 &&
    (responseCode as number) <= 599;

  return {
    errorCode: CODES.get(code) ?? 'MAIL_FAILED',
    smtpStatus: isSmtpStatus ? (responseCode as number) : null,
  };
}

/** The domain of the first address; null when it is not a plain one. */
export function addressDomain(to: unknown): string | null {
  const first = Array.isArray(to) ? to[0] : to;
  if (typeof first !== 'string') return null;
  const address = first.split(',')[0];
  const domain = /@([a-z0-9.-]{1,100})>?\s*$/i.exec(address)?.[1];
  return domain?.toLowerCase() ?? null;
}
