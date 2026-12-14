import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { OB_ENTITY_DEFS, ObEntityDef, ObEntityType } from './ObEntityTypes';
import {
  ObSearchResult,
  ScoreField,
  clampLimit,
  escapeLike,
  normaliseQuery,
  parseAmountQuery,
  parseTypes,
  rankResults,
  scoreCandidate,
} from './ObSearch.utils';

/** `can(action, subject)` from the request's CASL ability. */
export type CanFn = (action: string, subject: string) => boolean;

export interface ObSearchInput {
  q?: string;
  types?: string | string[];
  limit?: number | string;
}

export interface ObSearchResponse {
  query: string;
  results: ObSearchResult[];
  searchedTypes: ObEntityType[];
  skippedTypes: ObEntityType[];
}

type Row = Record<string, any>;

export const SEARCH_CONCURRENCY = 3;

/** Maps `items` with at most `limit` promises in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

const toDate = (value: unknown): string | null => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const toAmount = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

/**
 * Evenbooks A6: global search across contacts, items, accounts and documents. Pure read.
 * A type is searched only when the caller can View its engine subject.
 */
@Injectable()
export class ObSearchService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  public async search(
    input: ObSearchInput,
    can: CanFn,
  ): Promise<ObSearchResponse> {
    const q = normaliseQuery(input.q);
    const requested = parseTypes(input.types);
    const limit = clampLimit(input.limit);
    const amountQuery = parseAmountQuery(q);

    const searchedTypes = requested.filter((t) =>
      can('View', OB_ENTITY_DEFS[t].subject),
    );
    const skippedTypes = requested.filter((t) => !searchedTypes.includes(t));

    // At most SEARCH_CONCURRENCY queries at once: the tenant pool has 7 connections.
    const perType = await mapWithConcurrency(
      searchedTypes,
      SEARCH_CONCURRENCY,
      (t) => this.searchType(OB_ENTITY_DEFS[t], q, amountQuery, limit),
    );
    return {
      query: q,
      results: rankResults(perType.flat(), limit),
      searchedTypes,
      skippedTypes,
    };
  }

  /** Candidate rows of one type, already mapped to scored results. */
  public async searchType(
    def: ObEntityDef,
    q: string,
    amountQuery: number | null,
    limit: number,
  ): Promise<ObSearchResult[]> {
    const rows = await this.fetchRows(def, q, amountQuery, limit);
    return rows.map((row) => this.toResult(def, row, q, amountQuery));
  }

  private fetchRows(
    def: ObEntityDef,
    q: string,
    amountQuery: number | null,
    limit: number,
  ): Promise<Row[]> {
    const knex = this.tenantKnex();
    const like = `%${escapeLike(q)}%`;
    const query = knex(`${def.table} as t`).limit(limit);
    if (def.deletedCol) query.whereNull(`t.${def.deletedCol}`);

    // Evenbooks P4a: the alias `t` as the connection wraps it (`` `T` `` on tenant connections),
    // for raw expressions that must name the same alias as the FROM clause.
    const amountSql = def.amountSql?.(`${knex.raw('??', ['t']).toQuery()}.`);

    const textMatch = (b: Knex.QueryBuilder, cols: string[]) => {
      cols.forEach((col) => b.orWhere(col, 'like', like));
      if (amountQuery !== null && amountSql) {
        // Evenbooks P4a: a computed total (receipts, credit memos).
        b.orWhereRaw(`${amountSql} = ?`, [amountQuery]);
      } else if (amountQuery !== null && def.amountCol) {
        b.orWhere(`t.${def.amountCol}`, amountQuery);
      }
    };

    switch (def.kind) {
      case 'contact':
        query
          .select(
            't.id',
            't.displayName as title',
            't.companyName as companyName',
            't.email as email',
            't.balance as amount',
          )
          .where('t.contactService', def.contactService)
          .where((b) =>
            textMatch(b, ['t.displayName', 't.companyName', 't.email']),
          )
          .orderBy('t.displayName');
        break;
      case 'item':
        query
          .select(
            't.id',
            't.name as title',
            't.code as code',
            't.type as itemType',
            't.sellPrice as amount',
          )
          .where((b) => textMatch(b, ['t.name', 't.code']))
          .orderBy('t.name');
        break;
      case 'account':
        query
          .select(
            't.id',
            't.name as title',
            't.code as code',
            't.accountType as accountType',
          )
          .where((b) => textMatch(b, ['t.name', 't.code']))
          .orderBy('t.name');
        break;
      default: {
        const cols = [
          def.numberCol && `t.${def.numberCol}`,
          def.referenceCol && `t.${def.referenceCol}`,
          def.contactCol && 'c.displayName',
        ].filter(Boolean) as string[];
        query.select(
          't.id',
          def.numberCol
            ? `t.${def.numberCol} as number`
            : knex.raw('NULL as number'),
          def.referenceCol
            ? `t.${def.referenceCol} as reference`
            : knex.raw('NULL as reference'),
          amountSql
            ? knex.raw(`${amountSql} as amount`)
            : `t.${def.amountCol} as amount`,
          `t.${def.dateCol} as date`,
        );
        if (def.contactCol) {
          query
            .leftJoin('contacts as c', 'c.id', `t.${def.contactCol}`)
            .select('c.displayName as contactName');
        }
        query
          .where((b) => textMatch(b, cols))
          .orderBy(`t.${def.dateCol}`, 'desc')
          .orderBy('t.id', 'desc');
      }
    }
    return query;
  }

  private toResult(
    def: ObEntityDef,
    row: Row,
    q: string,
    amountQuery: number | null,
  ): ObSearchResult {
    let fields: ScoreField[];
    let title: string;
    let subtitle: string | null;
    let date: string | null = null;

    switch (def.kind) {
      case 'contact':
        title = row.title;
        subtitle = row.companyName || row.email || null;
        fields = [
          { name: 'name', value: row.title },
          { name: 'company_name', value: row.companyName, secondary: true },
          { name: 'email', value: row.email, secondary: true },
        ];
        break;
      case 'item':
        title = row.title;
        subtitle = [row.code, row.itemType].filter(Boolean).join(' · ') || null;
        fields = [
          { name: 'name', value: row.title },
          { name: 'sku', value: row.code },
        ];
        break;
      case 'account':
        title = row.code ? `${row.code} ${row.title}` : row.title;
        subtitle = row.accountType || null;
        fields = [
          { name: 'name', value: row.title },
          { name: 'code', value: row.code },
        ];
        break;
      default:
        title = row.number
          ? `${def.label} #${row.number}`
          : row.reference
            ? `${def.label} ${row.reference}`
            : `${def.label} ${row.id}`;
        subtitle = row.contactName || null;
        date = toDate(row.date);
        fields = [
          { name: 'number', value: row.number },
          { name: 'reference', value: row.reference, secondary: true },
          { name: 'contact', value: row.contactName, secondary: true },
        ];
    }
    const amount = toAmount(row.amount);
    const { score, matchedOn } = scoreCandidate(fields, q, amount, amountQuery);
    return {
      type: def.type,
      id: row.id,
      title,
      subtitle,
      amount,
      date,
      matchedOn,
      score,
    };
  }
}
