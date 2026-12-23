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
    'The database of a company cannot be reached right now. Try again later.',
  ],
  COMPANY_SUSPENDED: [HttpStatus.CONFLICT, 'This company is suspended.'],
  ROLE_NOT_FOUND: [
    HttpStatus.NOT_FOUND,
    'This company has no role with this id.',
  ],
  ALREADY_MEMBER: [
    HttpStatus.CONFLICT,
    'This person already belongs to this company.',
  ],
  NOT_A_MEMBER: [
    HttpStatus.NOT_FOUND,
    'This person does not belong to this company.',
  ],
  EMAIL_NOT_CONFIRMED: [
    HttpStatus.CONFLICT,
    'This person has not confirmed their email.',
  ],
  OWNER_CANNOT_BE_REMOVED: [
    HttpStatus.CONFLICT,
    'The company owner cannot be removed.',
  ],
  OWNER_MUST_STAY_ADMIN: [
    HttpStatus.CONFLICT,
    'The company owner is always an Admin.',
  ],
  CANNOT_DELETE_SELF: [HttpStatus.CONFLICT, 'You cannot remove yourself.'],
  CANNOT_AUTHORIZED_USER_MUTATE_ROLE: [
    HttpStatus.CONFLICT,
    'You cannot change your own role.',
  ],
  USER_HAS_ASSOCIATED_TRANSACTIONS: [
    HttpStatus.CONFLICT,
    'Credit notes or vendor credits of the company refer to this person.',
  ],
  REMOVAL_NOT_FINISHED: [
    HttpStatus.SERVICE_UNAVAILABLE,
    'The person has no access any more, but is still in the user list of the company. Try again.',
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
