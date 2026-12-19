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

/** Certificate failures that reach the caller with their own code. */
const CERTIFICATE_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
]);

/**
 * Whether a socket-level failure came from the TLS handshake. Nodemailer
 * reports `MAIL_SECURE=true` on a plaintext port as ESOCKET, with OpenSSL's
 * "wrong version number". Only used to choose the code; the text is not kept.
 */
function isTlsFailure(error: Record<string, unknown>): boolean {
  const { code, library, message } = error;
  if (typeof code === 'string') {
    if (/^ERR_(SSL|TLS)_/.test(code) || CERTIFICATE_CODES.has(code)) {
      return true;
    }
  }
  if (typeof library === 'string' && /ssl|tls/i.test(library)) return true;
  return (
    typeof message === 'string' &&
    /\b(ssl|tls)\b|wrong version number|certificate/i.test(message)
  );
}

/**
 * The failure as a short code. The text of the error is never used: mail
 * servers put addresses and other details in it.
 */
export function describeMailError(error: unknown): MailFailure {
  const fields = (error ?? {}) as Record<string, unknown>;
  const { code, responseCode } = fields;
  const isSmtpStatus =
    Number.isInteger(responseCode) &&
    (responseCode as number) >= 200 &&
    (responseCode as number) <= 599;

  return {
    errorCode: isTlsFailure(fields)
      ? 'MAIL_TLS_FAILED'
      : (CODES.get(code) ?? 'MAIL_FAILED'),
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
