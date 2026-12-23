import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ClsService, CLS_REQ } from 'nestjs-cls';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { AuthApiKeyAuthorizeService } from '@/modules/Auth/commands/AuthApiKeyAuthorization.service';
import { AuthSocketAuthorizationService } from '@/modules/Auth/commands/AuthSocketAuthorization.service';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';
import type { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { assertPaymentLinkAccessible } from '@/modules/PaymentLinks/payment-link.utils';

/** What `jsonwebtoken` throws for a token that is not valid (any more). */
const INVALID_TOKEN = [
  'JsonWebTokenError',
  'TokenExpiredError',
  'NotBeforeError',
];

/**
 * Who may open a payment link. A shared link is for anyone; any other link is
 * for members of its company. The payment link routes are public, so no guard
 * has checked the session or API key of the request: it is checked here.
 */
@Injectable()
export class PaymentLinkAccessService {
  constructor(
    private readonly cls: ClsService,
    private readonly sessions: AuthSocketAuthorizationService,
    private readonly apiKeys: AuthApiKeyAuthorizeService,
    private readonly memberAccess: MemberAccessService,
  ) {}

  async assertAccessible(
    paymentLink: Pick<PaymentLink, 'publicity' | 'expiryAt'>,
    organizationId: string,
  ): Promise<void> {
    const isMember =
      paymentLink.publicity !== 'public' &&
      (await this.isMember(organizationId));
    assertPaymentLinkAccessible(
      paymentLink,
      organizationId,
      isMember ? organizationId : undefined,
    );
  }

  private async isMember(organizationId: string): Promise<boolean> {
    const header = this.cls.get(CLS_REQ)?.headers?.authorization;
    const token = /^Bearer\s+(\S+)$/i.exec(String(header ?? '').trim())?.[1];
    if (!token) return false;

    if (getAuthApiKey(token)) {
      // Switches the request to the company of the key when it is valid.
      return (
        (await this.apiKeys.authorize(token)) &&
        this.cls.get('organizationId') === organizationId &&
        !(await this.memberAccess.isInactiveIn(
          this.cls.get('userId'),
          organizationId,
        ))
      );
    }
    try {
      await this.sessions.authorize(token, organizationId);
      return true;
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        INVALID_TOKEN.includes((error as Error)?.name)
      ) {
        return false;
      }
      throw error;
    }
  }
}
