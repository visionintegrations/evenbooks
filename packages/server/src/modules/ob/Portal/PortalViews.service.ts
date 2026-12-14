import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { AuthSocketAuthorizationService } from '@/modules/Auth/commands/AuthSocketAuthorization.service';

export const PORTAL_VIEWS_TABLE = 'obPortalViews';
export const MAX_VIEW_IDS = 200;
export type PortalViewSource = 'invoice_link' | 'portal';

/** Best effort only: a scanner running a normal-looking browser is still counted. */
const SCANNER_UA = /HeadlessChrome|bot|crawler|spider|preview/i;
export const isScannerUserAgent = (ua: unknown): boolean =>
  typeof ua === 'string' && SCANNER_UA.test(ua);

/** The optional dashboard session the public page sends with the beacon (and only with it). */
export interface ViewerSession {
  authorization?: string;
  organizationId?: string;
  userAgent?: string;
}

export interface InvoiceViews {
  invoice_id: number;
  first_viewed_at: string;
  last_viewed_at: string;
  view_count: number;
}

/**
 * Evenbooks M7e: the invoice "Viewed" indicator. The public page sends a beacon after it has
 * rendered; the data GETs record nothing. A fully signed-in user of the link's own company is not
 * counted; any other caller is (V2). Posts nothing. Stores no IP and no user agent.
 */
@Injectable()
export class PortalViewsService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly auth: AuthSocketAuthorizationService,
  ) {}

  /** Whether the beacon comes from a valid, fully signed-in user of `tenantId`. */
  async isOwnUser(tenantId: number, session: ViewerSession): Promise<boolean> {
    const header = session.authorization;
    if (typeof header !== 'string' || !/^Bearer\s+\S+$/i.test(header)) {
      return false;
    }
    const token = header.replace(/^Bearer\s+/i, '');
    try {
      const who = await this.auth.authorize(token, session.organizationId);
      return who.tenantId === tenantId;
    } catch {
      // Garbage, expired, revoked or first-step-only: an anonymous viewer.
      return false;
    }
  }

  /**
   * Records one view of a document the caller has already resolved from a valid public link (so CLS
   * is on the link's tenant). Scanners and the company's own users are skipped.
   */
  async recordView(
    tenantId: number,
    resourceId: number,
    source: PortalViewSource,
    session: ViewerSession,
  ): Promise<void> {
    if (isScannerUserAgent(session.userAgent)) return;
    if (await this.isOwnUser(tenantId, session)) return;
    const knex = this.tenantKnex();
    const now = moment().format('YYYY-MM-DD HH:mm:ss');
    await knex(PORTAL_VIEWS_TABLE)
      .insert({
        resourceType: 'SaleInvoice',
        resourceId,
        source,
        firstViewedAt: now,
        lastViewedAt: now,
        viewCount: 1,
      })
      .onConflict(['resourceType', 'resourceId', 'source'])
      .merge({
        lastViewedAt: now,
        viewCount: knex.raw('`view_count` + 1'),
      });
  }

  /** Views per invoice, the sources summed. At most 200 ids. */
  async invoiceViews(ids: number[]): Promise<InvoiceViews[]> {
    const unique = [...new Set(ids)];
    if (unique.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new ServiceError('INVALID_IDS', 'ids must be positive integers.');
    }
    if (unique.length > MAX_VIEW_IDS) {
      throw new ServiceError(
        'TOO_MANY_IDS',
        `At most ${MAX_VIEW_IDS} ids per request.`,
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!unique.length) return [];
    const rows = await this.tenantKnex()(PORTAL_VIEWS_TABLE)
      .where('resourceType', 'SaleInvoice')
      .whereIn('resourceId', unique)
      .groupBy('resourceId')
      .select('resourceId')
      .min({ firstViewedAt: 'firstViewedAt' })
      .max({ lastViewedAt: 'lastViewedAt' })
      .sum({ viewCount: 'viewCount' });
    return rows.map((r: any) => ({
      invoice_id: Number(r.resourceId),
      first_viewed_at: moment(r.firstViewedAt).format('YYYY-MM-DD HH:mm:ss'),
      last_viewed_at: moment(r.lastViewedAt).format('YYYY-MM-DD HH:mm:ss'),
      view_count: Number(r.viewCount),
    }));
  }
}
