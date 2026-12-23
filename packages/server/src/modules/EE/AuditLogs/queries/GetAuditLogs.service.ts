import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { AuditLog } from '../models/AuditLog.model';
import {
  AuditLogKey,
  AuditLogSource,
  mergeNewestFirst,
} from '@/modules/ob/AuditTrail/SecurityAuditEvents';
import { DEFAULT_AUDIT_LOG_PAGE_SIZE } from '@/modules/ob/AuditTrail/auditLogAccess';
import { SecurityAuditEventsService } from '@/modules/ob/AuditTrail/SecurityAuditEvents.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { GetAuditLogsQueryDto } from '../dtos/GetAuditLogsQuery.dto';
import { TransformerInjectable } from '@/modules/Transformer/TransformerInjectable.service';
import { GetAuditLogListTransformer } from '@/modules/AuditLogs/queries/GetAuditLogList.transformer';

export interface AuditLogListItem {
  id: number;
  source: AuditLogSource;
  userId: number | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  subject: string;
  subjectId: number | null;
  metadata: Record<string, unknown> | null;
  summary: string;
  ip: string | null;
  createdAt: string;
  createdAtFormatted: string;
}

@Injectable()
export class GetAuditLogsService {
  constructor(
    @Inject(AuditLog.name)
    private readonly auditLogModel: TenantModelProxy<typeof AuditLog>,
    private readonly transformer: TransformerInjectable,
    private readonly securityEvents: SecurityAuditEventsService,
  ) {}

  /**
   * One page of the books' audit log (tenant DB) and the company's sign-in and
   * security events (system DB), newest first. The two live in different
   * databases, so the page is cut from the newest keys of both, and only the
   * rows on the page are then loaded. The page depth is limited by the DTO.
   *
   * `withSecurity`: include the sign-in and security events (see
   * `maySeeSecurityEvents`). Without it only the books' entries are read.
   */
  async getAuditLogs(
    query: GetAuditLogsQueryDto,
    withSecurity: boolean,
  ): Promise<{
    data: AuditLogListItem[];
    pagination: { total: number; page: number; pageSize: number };
  }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_AUDIT_LOG_PAGE_SIZE;
    const offset = Math.max(0, page - 1) * pageSize;
    const filter = {
      subject: query.subject,
      action: query.action,
      userId: query.userId,
      from: query.from
        ? moment(query.from).startOf('day').format('YYYY-MM-DD HH:mm:ss')
        : undefined,
      to: query.to
        ? moment(query.to).endOf('day').format('YYYY-MM-DD HH:mm:ss')
        : undefined,
    };
    const books = () => {
      const q = this.auditLogModel().query();
      if (filter.subject?.length) q.whereIn('subject', filter.subject);
      if (filter.action?.length) q.whereIn('action', filter.action);
      if (filter.userId != null) q.where('userId', filter.userId);
      if (filter.from) q.where('createdAt', '>=', filter.from);
      if (filter.to) q.where('createdAt', '<=', filter.to);
      return q;
    };

    const [booksTotal, bookRows, security] = await Promise.all([
      books().resultSize(),
      books()
        .select('id', 'createdAt')
        .orderBy([
          { column: 'createdAt', order: 'desc' },
          { column: 'id', order: 'desc' },
        ])
        .limit(offset + pageSize),
      withSecurity
        ? this.securityEvents.newestKeys(filter, offset + pageSize)
        : { total: 0, keys: [] },
    ]);
    const keys = mergeNewestFirst(
      bookRows.map(
        (row): AuditLogKey => ({
          source: 'books',
          id: row.id,
          createdAt: row.createdAt,
        }),
      ),
      security.keys,
      offset,
      pageSize,
    );

    return {
      data: await this.loadRows(keys),
      pagination: { total: booksTotal + security.total, page, pageSize },
    };
  }

  /** The full rows of one page, in the order of the keys. */
  private async loadRows(keys: AuditLogKey[]): Promise<AuditLogListItem[]> {
    const idsOf = (source: AuditLogSource) =>
      keys.filter((key) => key.source === source).map((key) => key.id);
    const bookIds = idsOf('books');

    const [books, security] = await Promise.all([
      bookIds.length
        ? this.auditLogModel()
            .query()
            .whereIn('id', bookIds)
            .withGraphFetched('tenantUser')
        : [],
      this.securityEvents.rowsById(idsOf('security')),
    ]);
    const booksById = new Map<number, AuditLog>(
      books.map((row): [number, AuditLog] => [row.id, row]),
    );
    const found = keys.flatMap((key) => {
      const row =
        key.source === 'books' ? booksById.get(key.id) : security.get(key.id);
      return row ? [{ source: key.source, row }] : [];
    });
    const items = (await this.transformer.transform(
      found.map(({ row }) => row),
      new GetAuditLogListTransformer(),
    )) as Array<Omit<AuditLogListItem, 'source'>>;

    return items.map((item, index) => ({
      ...item,
      source: found[index].source,
    }));
  }
}
