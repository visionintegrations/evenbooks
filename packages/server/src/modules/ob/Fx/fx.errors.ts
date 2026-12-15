import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/** Evenbooks M8-FX error codes. */
export const FX_ERRORS = {
  EXCHANGE_RATE_REQUIRED: 'EXCHANGE_RATE_REQUIRED',
  INVALID_EXCHANGE_RATE: 'INVALID_EXCHANGE_RATE',
  EXCHANGE_RATE_EXISTS: 'EXCHANGE_RATE_EXISTS',
  EXCHANGE_RATE_NOT_FOUND: 'EXCHANGE_RATE_NOT_FOUND',
  EXCHANGE_RATE_IN_USE: 'EXCHANGE_RATE_IN_USE',
  EXCHANGE_RATE_HOME_CURRENCY: 'EXCHANGE_RATE_HOME_CURRENCY',
  CURRENCY_NOT_FOUND: 'CURRENCY_NOT_FOUND',
  MULTI_CURRENCY_DISABLED: 'MULTI_CURRENCY_DISABLED',
  MULTI_CURRENCY_IN_USE: 'MULTI_CURRENCY_IN_USE',
  FOREIGN_CURRENCY_NOT_SUPPORTED: 'FOREIGN_CURRENCY_NOT_SUPPORTED',
  /** A document or account is in a currency the transaction cannot take (slice 3). */
  CURRENCY_MISMATCH: 'CURRENCY_MISMATCH',
  /** A checked field was sent under two names (camelCase and snake_case). */
  AMBIGUOUS_FIELD: 'AMBIGUOUS_FIELD',
  /** An account / contact id field holds a list, object or boolean. */
  INVALID_ID_FIELD: 'INVALID_ID_FIELD',
} as const;

export const fxError = (
  type: keyof typeof FX_ERRORS,
  message: string,
  payload?: unknown,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
) => new ServiceError(FX_ERRORS[type], message, payload, status);
