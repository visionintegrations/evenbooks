import type { Knex } from 'knex';
import { LedgerRowsReader } from '../LedgerRowsReader.service';
import type { AccountInfo } from '../report.types';
import { toMilli } from '../money';
import { LIST_COLUMNS, TRANSACTION_SQL_FIELDS } from './catalogue';
import type { Catalogue, FieldDef, Source, SpecFilter } from './spec';

/**
 * Evenbooks M7.4d: compiles validated spec filters into Knex where clauses.
 * Identifiers come only from the catalogue and the tables below; every value
 * is a bound parameter. Callers pass the Knex builder of the source query.
 */

type QB = Knex.QueryBuilder;

const LEDGER_TABLE = 'accounts_transactions';
const CF_VALUES = 'ob_custom_field_values';
const TRACKING = 'account_transaction_tracking_categories';
const EXPENSES = 'expenses_transactions';

/** Escapes LIKE wildcards so `contains` matches the text literally. */
export const likePattern = (text: string) =>
  `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const valueColumn = (def: FieldDef) =>
  def.type === 'number'
    ? 'cfv.value_number'
    : def.type === 'date'
      ? 'cfv.value_date'
      : 'cfv.value_text';

/** A comparison on one column for eq/neq/in/contains/gte/lte/between. */
const compare = (qb: QB, column: string, filter: SpecFilter) => {
  const v = filter.value;
  switch (filter.op) {
    case 'eq':
      qb.where(column, v as string);
      break;
    case 'neq':
      qb.whereNot(column, v as string);
      break;
    case 'in':
      qb.whereIn(column, v as string[]);
      break;
    case 'contains':
      qb.whereRaw(`?? LIKE ? ESCAPE '\\\\'`, [column, likePattern(String(v))]);
      break;
    case 'gte':
      qb.where(column, '>=', v as string);
      break;
    case 'lte':
      qb.where(column, '<=', v as string);
      break;
    case 'between': {
      const [a, b] = v as string[];
      qb.where(column, '>=', a).where(column, '<=', b);
      break;
    }
    default:
      break;
  }
};

/**
 * A custom field condition: the record has (or lacks) a value matching the
 * filter. `entityType` is a constant (list sources) or the ledger column
 * holding the document type; `entityId` is the record id column.
 */
const customFieldCondition = (
  qb: QB,
  def: FieldDef,
  filter: SpecFilter,
  entity: {
    typeColumn?: string;
    typeValue?: string;
    idColumn: string;
    /** Readable entity types: values on other record types never match. */
    allowedTypes?: string[];
  },
) => {
  const column = valueColumn(def);
  const negate = filter.op === 'neq' || filter.op === 'is_empty';
  const sub = (s: QB) => {
    s.select(s.client.raw('1'))
      .from(`${CF_VALUES} as cfv`)
      .where('cfv.field_id', def.customFieldId!)
      .whereRaw('?? = ??', ['cfv.entity_id', entity.idColumn]);
    if (entity.typeColumn)
      s.whereRaw('?? = ??', ['cfv.entity_type', entity.typeColumn]);
    else s.where('cfv.entity_type', entity.typeValue!);
    if (entity.allowedTypes) s.whereIn('cfv.entity_type', entity.allowedTypes);
    if (filter.op === 'is_empty' || filter.op === 'not_empty') {
      s.whereNotNull(column);
      if (column === 'cfv.value_text') s.whereNot(column, '');
    } else {
      compare(s, column, {
        ...filter,
        op: filter.op === 'neq' ? 'eq' : filter.op,
      });
    }
  };
  if (negate) qb.whereNotExists(sub);
  else qb.whereExists(sub);
};

/** Class/Location: the ledger line carries (or lacks) an option of the category. */
const trackingCondition = (
  qb: QB,
  categoryId: number | null,
  filter: SpecFilter,
) => {
  if (!categoryId) {
    // Tracking off: no line has the dimension.
    if (filter.op !== 'is_empty') qb.whereRaw('1 = 0');
    return;
  }
  const sub = (s: QB) => {
    s.select(s.client.raw('1'))
      .from(`${TRACKING} as trk`)
      .whereRaw('?? = ??', ['trk.account_transaction_id', `${LEDGER_TABLE}.id`])
      .where('trk.category_id', categoryId);
    if (filter.op === 'in')
      s.whereIn('trk.option_id', filter.value as number[]);
  };
  if (filter.op === 'is_empty') qb.whereNotExists(sub);
  else qb.whereExists(sub);
};

/**
 * SQL pre-filter for the computed Name (contact) column, so a tight filter
 * does not read the whole ledger toward the row cap. It is a superset of the
 * exact rule in lineContacts.ts (the line's own contact, else a contact of
 * another line of the same transaction, else an expense's payee; never for a
 * bank deposit); the code filter still runs after the read for the exact match.
 */
const contactPrefilter = (qb: QB, filter: SpecFilter) => {
  if (filter.op !== 'in') return;
  const ids = filter.value as number[];
  if (!ids.length) {
    qb.whereRaw('1 = 0');
    return;
  }
  qb.where((w) =>
    w.whereIn(`${LEDGER_TABLE}.contact_id`, ids).orWhere((none) =>
      none
        .whereNull(`${LEDGER_TABLE}.contact_id`)
        // NULL reference_type must survive: `<>` alone would drop it.
        .where((rt) =>
          rt
            .whereNull(`${LEDGER_TABLE}.reference_type`)
            .orWhereNot(`${LEDGER_TABLE}.reference_type`, 'BankDeposit'),
        )
        .where((fb) =>
          fb
            .whereExists((s) =>
              s
                .select(s.client.raw('1'))
                .from(`${LEDGER_TABLE} as sib`)
                .whereRaw('?? = ??', [
                  'sib.reference_type',
                  `${LEDGER_TABLE}.reference_type`,
                ])
                .whereRaw('?? = ??', [
                  'sib.reference_id',
                  `${LEDGER_TABLE}.reference_id`,
                ])
                .whereIn('sib.contact_id', ids),
            )
            .orWhere((ex) =>
              ex
                .where(`${LEDGER_TABLE}.reference_type`, 'Expense')
                .whereExists((s) =>
                  s
                    .select(s.client.raw('1'))
                    .from(`${EXPENSES} as exp`)
                    .whereRaw('?? = ??', [
                      'exp.id',
                      `${LEDGER_TABLE}.reference_id`,
                    ])
                    .whereIn('exp.payee_id', ids),
                ),
            ),
        ),
    ),
  );
};

const AMOUNT_OPS: Record<string, string> = { eq: '=', gte: '>=', lte: '<=' };

/**
 * `(a - b) op value` on the ledger's decimal columns (value bound as a decimal).
 * Both columns are nullable; NULL counts as 0, as in the per-row code filter.
 */
const signedCompare = (
  qb: QB,
  plus: 'debit' | 'credit',
  filter: SpecFilter,
) => {
  const minus = plus === 'debit' ? 'credit' : 'debit';
  const cols = [`${LEDGER_TABLE}.${plus}`, `${LEDGER_TABLE}.${minus}`];
  const cmp = (op: string, v: unknown) =>
    qb.whereRaw(
      `(COALESCE(??, 0) - COALESCE(??, 0)) ${op} CAST(? AS DECIMAL(20,3))`,
      [...cols, String(v)],
    );
  if (filter.op === 'between') {
    const [a, b] = filter.value as string[];
    cmp('>=', a);
    cmp('<=', b);
  } else cmp(AMOUNT_OPS[filter.op], filter.value);
};

/**
 * SQL pre-filter for Amount (normal-signed: credit - debit on credit-normal
 * accounts, else debit - credit) and Net (debit - credit). Same rule as
 * transactionRow in ReportBuilder.service.ts; the code filter still runs.
 */
const amountPrefilter = (
  qb: QB,
  filter: SpecFilter,
  accounts: Map<number, AccountInfo>,
) => {
  if (!(filter.op in AMOUNT_OPS) && filter.op !== 'between') return;
  if (filter.field === 'net') {
    signedCompare(qb, 'debit', filter);
    return;
  }
  const creditIds = [...accounts.values()]
    .filter((a) => a.normal === 'credit')
    .map((a) => a.id);
  if (!creditIds.length) {
    signedCompare(qb, 'debit', filter);
    return;
  }
  qb.where((w) =>
    w
      .where((c) => {
        c.whereIn(`${LEDGER_TABLE}.account_id`, creditIds);
        signedCompare(c, 'credit', filter);
      })
      .orWhere((d) => {
        d.whereNotIn(`${LEDGER_TABLE}.account_id`, creditIds);
        signedCompare(d, 'debit', filter);
      }),
  );
};

export interface TransactionCompileContext {
  accounts: Map<number, AccountInfo>;
  classCategoryId: number | null;
  locationCategoryId: number | null;
  /** Document types whose custom field values the caller may read. */
  customEntityTypes?: string[];
}

export interface CompiledFilters {
  /** Applies the SQL part to the source query's Knex builder. */
  apply: (qb: QB) => void;
  /** Filters evaluated per row after the read. */
  code: SpecFilter[];
}

/** Account and account-type filters resolve to account ids (sub-accounts included). */
export const resolveAccountIds = (
  filters: SpecFilter[],
  accounts: Map<number, AccountInfo>,
): number[] | null => {
  let ids: number[] | null = null;
  const intersect = (next: number[]) => {
    ids = ids ? ids.filter((id) => next.includes(id)) : next;
  };
  filters.forEach((filter) => {
    if (filter.field === 'account') {
      if (filter.op === 'in') {
        intersect(
          LedgerRowsReader.withSubaccounts(accounts, filter.value as number[]),
        );
      } else if (filter.op === 'is_empty') intersect([]);
    }
    if (filter.field === 'account_type') {
      if (filter.op === 'is_empty') {
        intersect([]);
        return;
      }
      if (filter.op === 'not_empty') return;
      const wanted =
        filter.op === 'in'
          ? (filter.value as string[])
          : [String(filter.value)];
      const match = (type: string) =>
        filter.op === 'neq' ? !wanted.includes(type) : wanted.includes(type);
      intersect(
        [...accounts.values()]
          .filter((a) => match(a.accountType))
          .map((a) => a.id),
      );
    }
  });
  return ids;
};

/** Compiles transaction-source filters (ledger lines). */
export const compileTransactionFilters = (
  filters: SpecFilter[],
  catalogue: Catalogue,
  ctx: TransactionCompileContext,
): CompiledFilters => {
  const sql = filters.filter(
    (fl) => TRANSACTION_SQL_FIELDS.has(fl.field) || fl.field.startsWith('cf_'),
  );
  const code = filters.filter((fl) => !sql.includes(fl));
  const accountIds = resolveAccountIds(sql, ctx.accounts);

  const apply = (qb: QB) => {
    code.forEach((filter) => {
      if (filter.field === 'contact') contactPrefilter(qb, filter);
      if (filter.field === 'amount' || filter.field === 'net')
        amountPrefilter(qb, filter, ctx.accounts);
    });
    if (accountIds) {
      if (accountIds.length) qb.whereIn('accountId', accountIds);
      else qb.whereRaw('1 = 0');
    }
    sql.forEach((filter) => {
      const def = catalogue.get(filter.field)!;
      switch (filter.field) {
        case 'account':
        case 'account_type':
          return;
        case 'date':
          if (filter.op === 'is_empty') qb.whereRaw('1 = 0');
          else if (filter.op !== 'not_empty') compare(qb, 'date', filter);
          return;
        case 'transaction_type':
          if (filter.op === 'is_empty') qb.whereRaw('1 = 0');
          else if (filter.op !== 'not_empty')
            compare(qb, 'referenceType', filter);
          return;
        case 'memo':
          if (filter.op === 'is_empty')
            qb.where((w) => w.whereNull('note').orWhere('note', ''));
          else if (filter.op === 'not_empty')
            qb.whereNotNull('note').whereNot('note', '');
          else compare(qb, 'note', filter);
          return;
        case 'debit':
        case 'credit':
          if (filter.op === 'is_empty') qb.where(filter.field, 0);
          else if (filter.op === 'not_empty') qb.whereNot(filter.field, 0);
          else compare(qb, filter.field, filter);
          return;
        case 'class':
          trackingCondition(qb, ctx.classCategoryId, filter);
          return;
        case 'location':
          trackingCondition(qb, ctx.locationCategoryId, filter);
          return;
        default:
          customFieldCondition(qb, def, filter, {
            typeColumn: `${LEDGER_TABLE}.reference_type`,
            idColumn: `${LEDGER_TABLE}.reference_id`,
            allowedTypes: ctx.customEntityTypes ?? [],
          });
      }
    });
  };
  return { apply, code };
};

const LIST_TABLE: Record<Exclude<Source, 'transactions'>, string> = {
  customers: 'contacts',
  vendors: 'contacts',
  items: 'items',
};
const LIST_ENTITY: Record<Exclude<Source, 'transactions'>, string> = {
  customers: 'Customer',
  vendors: 'Vendor',
  items: 'Item',
};

/** Compiles customers/vendors/items filters (all in SQL). */
export const compileListFilters = (
  source: Exclude<Source, 'transactions'>,
  filters: SpecFilter[],
  catalogue: Catalogue,
): CompiledFilters => {
  const table = LIST_TABLE[source];
  const apply = (qb: QB) => {
    filters.forEach((filter) => {
      const def = catalogue.get(filter.field)!;
      if (def.customFieldId) {
        customFieldCondition(qb, def, filter, {
          typeValue: LIST_ENTITY[source],
          idColumn: `${table}.id`,
        });
        return;
      }
      const column = LIST_COLUMNS[source][filter.field];
      if (filter.field === 'status') {
        if (filter.op === 'is_empty') qb.whereRaw('1 = 0');
        if (filter.op === 'not_empty') return;
        const values =
          filter.op === 'in' ? (filter.value as string[]) : [filter.value];
        const wantActive = values.includes('active');
        const wantInactive = values.includes('inactive');
        const positive = filter.op === 'neq' ? !wantActive : wantActive;
        const negative = filter.op === 'neq' ? !wantInactive : wantInactive;
        if (positive && !negative) qb.where(column, true);
        else if (!positive && negative) qb.where(column, false);
        else if (!positive && !negative) qb.whereRaw('1 = 0');
        return;
      }
      if (filter.op === 'is_empty') {
        if (def.type === 'money' || def.type === 'number')
          qb.where((w) => w.whereNull(column).orWhere(column, 0));
        else qb.where((w) => w.whereNull(column).orWhere(column, ''));
      } else if (filter.op === 'not_empty') {
        if (def.type === 'money' || def.type === 'number')
          qb.whereNotNull(column).whereNot(column, 0);
        else qb.whereNotNull(column).whereNot(column, '');
      } else compare(qb, column, filter);
    });
  };
  return { apply, code: [] };
};

// ---------------------------------------------------------------------------
// Code filters (computed transaction fields)
// ---------------------------------------------------------------------------

export type RowValue = string | number | bigint | null;

const isEmptyValue = (v: RowValue) => v === null || v === '' || v === 0n;

/** Whether a computed row value passes a filter (money values are bigint milli). */
export const matchesCodeFilter = (
  value: RowValue,
  filter: SpecFilter,
  def: FieldDef,
  /** The id behind an `ids` field (e.g. the contact id), when the filter lists ids. */
  id?: number | null,
): boolean => {
  if (filter.op === 'is_empty')
    return def.filter === 'ids' ? !id : isEmptyValue(value);
  if (filter.op === 'not_empty')
    return def.filter === 'ids' ? !!id : !isEmptyValue(value);
  if (def.filter === 'ids') {
    return !!id && (filter.value as number[]).includes(id);
  }
  if (def.type === 'money' || def.type === 'number') {
    const n = typeof value === 'bigint' ? value : toMilli(value ?? 0);
    const m = (x: unknown) => toMilli(x);
    switch (filter.op) {
      case 'eq':
        return n === m(filter.value);
      case 'neq':
        return n !== m(filter.value);
      case 'gte':
        return n >= m(filter.value);
      case 'lte':
        return n <= m(filter.value);
      case 'between': {
        const [a, b] = filter.value as string[];
        return n >= m(a) && n <= m(b);
      }
      default:
        return false;
    }
  }
  const s = value === null ? '' : String(value);
  const lower = s.toLowerCase();
  switch (filter.op) {
    case 'eq':
      return lower === String(filter.value).toLowerCase();
    case 'neq':
      return lower !== String(filter.value).toLowerCase();
    case 'in':
      return (filter.value as Array<string | number>).map(String).includes(s);
    case 'contains':
      return lower.includes(String(filter.value).toLowerCase());
    case 'gte':
      return s >= String(filter.value);
    case 'lte':
      return s <= String(filter.value);
    case 'between': {
      const [a, b] = filter.value as string[];
      return s >= String(a) && s <= String(b);
    }
    default:
      return false;
  }
};
