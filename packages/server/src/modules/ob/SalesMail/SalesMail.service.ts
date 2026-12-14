import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObSentMail } from './models/ObSentMail.model';
import { latestByDoc, SentDocType } from './SalesMail.rules';

/** Evenbooks M8 P3: the sent-mail log and the "is SMTP set up" check. */
@Injectable()
export class SalesMailService {
  constructor(
    private readonly config: ConfigService,
    private readonly cls: ClsService,

    @Inject(ObSentMail.name)
    private readonly sentMailModel: TenantModelProxy<typeof ObSentMail>,
  ) {}

  /** False when no SMTP host is set: queued engine mail would fail, so the web says so up front. */
  isConfigured(): boolean {
    return !!this.config.get('mail.host');
  }

  async record(
    docType: SentDocType,
    docId: number,
    to: readonly string[],
    subject?: string | null,
  ) {
    let userId: number | null = null;
    try {
      userId = this.cls.get('userId') ?? null;
    } catch {
      userId = null; // outside a request (queue job without a CLS context)
    }
    return this.sentMailModel()
      .query()
      .insert({
        docType,
        docId,
        sentTo: to.join(', ').slice(0, 2000),
        subject: subject ? String(subject).slice(0, 500) : null,
        sentAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        userId,
      });
  }

  /** Latest send per document for the given ids. */
  async latest(docType: SentDocType, docIds: number[]) {
    if (docIds.length === 0) return { sentMails: [] };
    const rows = await this.sentMailModel()
      .query()
      .where('docType', docType)
      .whereIn('docId', docIds);
    return {
      sentMails: latestByDoc(rows).map((r) => ({
        docType,
        docId: r.docId,
        sentTo: r.sentTo,
        sentAt: r.sentAt,
        count: r.count,
      })),
    };
  }
}
