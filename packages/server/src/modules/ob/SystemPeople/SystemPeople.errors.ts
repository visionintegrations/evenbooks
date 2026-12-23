import { HttpStatus } from '@nestjs/common';
import { SystemAdminWriteRefused } from '@/modules/ob/SystemAdmin/SystemAdminWrite.service';

const REFUSALS = {
  PERSON_NOT_FOUND: [HttpStatus.NOT_FOUND, 'There is no login with this id.'],
  PERSON_INACTIVE: [HttpStatus.CONFLICT, 'This login is deactivated.'],
  PERSON_CHANGED: [
    HttpStatus.CONFLICT,
    'The companies of this person just changed. Try again.',
  ],
  CONFIRMATION_MISMATCH: [
    HttpStatus.BAD_REQUEST,
    'Type the email of the person exactly as it is shown.',
  ],
  CANNOT_DEACTIVATE_SELF: [
    HttpStatus.CONFLICT,
    'You cannot deactivate your own login.',
  ],
  LAST_ADMIN_REQUIRED: [
    HttpStatus.CONFLICT,
    'This person is the only active Admin of a company. Give the company another Admin first.',
  ],
  COMPANY_NOT_FOUND: [
    HttpStatus.NOT_FOUND,
    'There is no company with this id.',
  ],
  COMPANY_NOT_READY: [HttpStatus.CONFLICT, 'This company is not set up yet.'],
  COMPANY_BEING_DELETED: [
    HttpStatus.CONFLICT,
    'This company is being deleted.',
  ],
  COMPANY_NOT_READABLE: [
    HttpStatus.SERVICE_UNAVAILABLE,
    'The database of a company cannot be read right now. Try again later.',
  ],
  COMPANY_NOT_USABLE: [
    HttpStatus.CONFLICT,
    'This person cannot use this company, so it cannot be their default.',
  ],
} as const satisfies Record<string, readonly [HttpStatus, string]>;

export type SystemPeopleRefusal = keyof typeof REFUSALS;

/** `about` is added to the message, such as the name of the company. */
export const refusePeople = (
  code: SystemPeopleRefusal,
  about?: string,
): SystemAdminWriteRefused =>
  new SystemAdminWriteRefused(
    code,
    about ? `${REFUSALS[code][1]} (${about})` : REFUSALS[code][1],
    REFUSALS[code][0],
  );

/** An id as it was sent, in the path or in the body; null when it is not one. */
export const parseId = (value: unknown): number | null =>
  /^[1-9]\d{0,14}$/.test(
    typeof value === 'number' || typeof value === 'string' ? `${value}` : '',
  )
    ? Number(value)
    : null;
