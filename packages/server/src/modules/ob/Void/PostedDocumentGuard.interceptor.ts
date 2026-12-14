/**
 * Evenbooks (A1): HTTP-level guard that replaces hard delete of posted documents with void.
 * - DELETE / bulk-delete of a posted document -> POSTED_DOCUMENT_CANNOT_BE_DELETED.
 * - validate-bulk-delete reports posted ids as non-deletable.
 * - Any other write to a voided document -> DOCUMENT_VOIDED.
 * Internal engine flows (e.g. uncategorizing a bank line) call services directly and are
 * not affected.
 */
import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Knex } from 'knex';
import { Observable, of } from 'rxjs';
import { map } from 'rxjs/operators';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  isDocumentPosted,
  matchDocumentRoute,
  VoidDocumentDescriptor,
} from './VoidDocuments.registry';
import { isMissingTable } from '../BooksClosing/ClosingDate.service';
import { VOIDS_TABLE } from './VoidDocument.service';

const POSTED_DELETE_MESSAGE =
  'Posted transactions cannot be deleted. Void the transaction instead.';

@Injectable()
export class PostedDocumentGuardInterceptor implements NestInterceptor {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const routePath: string | undefined = req?.route?.path;
    if (!routePath) return next.handle();

    const match = matchDocumentRoute(req.method, routePath);
    if (!match) return next.handle();
    const { descriptor, kind } = match;

    if (kind === 'delete' || kind === 'mutate') {
      // Fail closed: the handler must see exactly the id this guard checked.
      const id = parseDocumentId(req.params?.[match.paramName]);
      req.params[match.paramName] = String(id);

      if (kind === 'delete') {
        const doc = await this.findDocument(descriptor, id);
        if (doc && isDocumentPosted(descriptor, doc)) {
          throw new ServiceError(
            'POSTED_DOCUMENT_CANNOT_BE_DELETED',
            POSTED_DELETE_MESSAGE,
            { documentType: descriptor.type, ids: [id] },
          );
        }
      }
      if (await this.isVoided(descriptor, id)) {
        throw new ServiceError(
          'DOCUMENT_VOIDED',
          'The transaction is voided and can no longer be changed.',
          { documentType: descriptor.type, id },
        );
      }
      return next.handle();
    }

    const ids = parseBulkIds(req.body?.ids);
    req.body.ids = ids;
    const postedIds = await this.findPostedIds(descriptor, ids);

    if (kind === 'bulk-delete') {
      if (postedIds.length) {
        const skip =
          req.body?.skipUndeletable ?? req.body?.skip_undeletable ?? false;
        if (skip === true || skip === 'true') {
          req.body.ids = ids.filter((i) => !postedIds.includes(i));
          if (!req.body.ids.length) {
            // Nothing left to delete: answer without calling the engine handler.
            return of({ ids: [] });
          }
        } else {
          throw new ServiceError(
            'POSTED_DOCUMENT_CANNOT_BE_DELETED',
            POSTED_DELETE_MESSAGE,
            { documentType: descriptor.type, ids: postedIds },
          );
        }
      }
      return next.handle();
    }
    // validate-bulk-delete: move posted ids to the non-deletable side.
    return next
      .handle()
      .pipe(map((res) => adjustValidateBulkDelete(res, postedIds)));
  }

  /**
   * Reads the void record directly: this interceptor must only depend on static
   * providers (VoidDocumentService is request-scoped through the ledger
   * repositories, which would leave a global interceptor without its dependencies).
   */
  private async isVoided(
    descriptor: VoidDocumentDescriptor,
    id: number,
  ): Promise<boolean> {
    try {
      const row = await this.tenantKnex()(VOIDS_TABLE)
        .where({ documentType: descriptor.type, documentId: id })
        .first('id');
      return !!row;
    } catch (e) {
      if (isMissingTable(e)) return false;
      throw e;
    }
  }

  private findDocument(descriptor: VoidDocumentDescriptor, id: number) {
    return this.tenantKnex()(descriptor.table).where('id', id).first();
  }

  private async findPostedIds(
    descriptor: VoidDocumentDescriptor,
    ids: number[],
  ): Promise<number[]> {
    if (!ids.length) return [];
    const rows = await this.tenantKnex()(descriptor.table).whereIn('id', ids);
    return rows
      .filter((r) => isDocumentPosted(descriptor, r))
      .map((r) => Number(r.id));
  }
}

const INVALID_ID_MESSAGE = 'The document id must be a positive integer.';

/** Accepts only canonical decimal ids (digits only, safe integer); otherwise 400. */
export function parseDocumentId(raw: unknown): number {
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) {
    throw new ServiceError('INVALID_DOCUMENT_ID', INVALID_ID_MESSAGE);
  }
  const id = Number(text);
  if (!Number.isSafeInteger(id)) {
    throw new ServiceError('INVALID_DOCUMENT_ID', INVALID_ID_MESSAGE);
  }
  return id;
}

/** Bulk ids: a non-empty array of canonical ids, normalised to numbers; otherwise 400. */
export function parseBulkIds(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ServiceError('INVALID_DOCUMENT_ID', INVALID_ID_MESSAGE);
  }
  return raw.map(parseDocumentId);
}

/** Works on camelCase or snake_case responses (interceptor order is not guaranteed). */
export function adjustValidateBulkDelete(res: any, postedIds: number[]) {
  if (!res || !postedIds.length) return res;
  const camel = 'deletableIds' in res;
  const dKey = camel ? 'deletableIds' : 'deletable_ids';
  const nKey = camel ? 'nonDeletableIds' : 'non_deletable_ids';
  const deletable: number[] = (res[dKey] ?? []).filter(
    (i: number) => !postedIds.includes(Number(i)),
  );
  const nonDeletable: number[] = Array.from(
    new Set([...(res[nKey] ?? []), ...postedIds.map(Number)]),
  );
  return {
    ...res,
    [dKey]: deletable,
    [nKey]: nonDeletable,
    [camel ? 'deletableCount' : 'deletable_count']: deletable.length,
    [camel ? 'nonDeletableCount' : 'non_deletable_count']: nonDeletable.length,
  };
}
