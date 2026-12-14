import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService, CLS_REQ } from 'nestjs-cls';
import { createHash } from 'crypto';
import { ObAuthEvent } from './models/ObAuthEvent.model';
import type { ObAuthEventType } from './Security.constants';

export interface RecordAuthEventInput {
  event: ObAuthEventType;
  userId?: number | null;
  actorUserId?: number | null;
  tenantId?: number | null;
  /** Small JSON-able detail, e.g. the method. Never codes, secrets or tokens. */
  detail?: Record<string, string | number | boolean | null>;
}

const MAX_USER_AGENT = 255;
const MAX_DETAIL = 255;

/**
 * Hashes an email for a failed sign-in of an unknown account, so the event
 * links attempts on one address without storing the address.
 */
export function hashEmail(email: string): string {
  return createHash('sha256')
    .update(
      String(email ?? '')
        .trim()
        .toLowerCase(),
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * Writes `ob_auth_events` rows (Evenbooks M8a). A failed write is logged and
 * never fails the sign-in or the change it records.
 */
@Injectable()
export class AuthEventsService {
  private readonly logger = new Logger(AuthEventsService.name);

  constructor(
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
    private readonly cls: ClsService,
  ) {}

  public async record(input: RecordAuthEventInput): Promise<void> {
    try {
      const { ip, userAgent } = this.requestInfo();
      const detail = input.detail ? JSON.stringify(input.detail) : null;

      await this.authEventModel.query().insert({
        event: input.event,
        userId: input.userId ?? null,
        actorUserId: input.actorUserId ?? null,
        tenantId: input.tenantId ?? null,
        detail: detail ? detail.slice(0, MAX_DETAIL) : null,
        ip,
        userAgent,
        createdAt: new Date(),
      });
    } catch (error) {
      this.logger.error(
        `Cannot record the auth event ${input.event}: ${error?.message}`,
      );
    }
  }

  private requestInfo(): { ip: string | null; userAgent: string | null } {
    let req: any;
    try {
      req = this.cls.isActive() ? this.cls.get(CLS_REQ) : undefined;
    } catch {
      req = undefined;
    }
    const ip = req?.ip ? String(req.ip).slice(0, 64) : null;
    const rawAgent = req?.headers?.['user-agent'];
    const userAgent = rawAgent
      ? String(rawAgent).slice(0, MAX_USER_AGENT)
      : null;

    return { ip, userAgent };
  }
}
