import { UnauthorizedException } from '@nestjs/common';
import { ERRORS } from '../Auth.constants';

export class InvitationPendingException extends UnauthorizedException {
  constructor() {
    super({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Use the link in your invitation email to join first.',
      code: ERRORS.INVITATION_PENDING,
      errors: [{ type: ERRORS.INVITATION_PENDING }],
    });
  }
}
