import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { chunk } from 'lodash';
import type { Knex } from 'knex';
import { KnexTimeoutError } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Item } from '@/modules/Items/models/Item';
import { AccountingBasisService } from '@/modules/FinancialStatements/common/AccountingBasisService';
import { DimensionSettingsService } from '../../Dimensions/DimensionSettings.service';
import { ObCustomField } from '../../CustomFields/models/ObCustomField.model';
import { ObCustomFieldTarget } from '../../CustomFields/models/ObCustomFieldTarget.model';
import { ObCustomFieldValue } from '../../CustomFields/models/ObCustomFieldValue.model';
import { LedgerRowsReader } from '../LedgerRowsReader.service';
import { normalAmount, toMilli } from '../money';
import {
  AccountInfo,
  Basis,
  LedgerRow,
  ReportResult,
  transactionTypeLabel,
} from '../report.types';
import { BuilderRow, ReportTooLargeError, buildReport } from './aggregate';
import {
  CatalogueCustomField,
  LIST_COLUMNS,
  readableEntityTypes,
  accountTypeLabel,
  buildCatalogue,
  customFieldKey,
} from './catalogue';
import {
  RowValue,
  compileListFilters,
  compileTransactionFilters,
  matchesCodeFilter,
} from './compile';
import {
  BUILDER_LIMITS,
  Catalogue,
  FieldDef,
  REPORT_BUILDER_ERRORS,
  ReportSpec,
  Source,
  validateSpec,
} from './spec';

type AbilityLike = { can: (action: string, subject: string) => boolean };

const ID_CHUNK = 1000;
const SOURCE_TITLES: Record<Source, string> = {
  transactions: 'Custom transaction report',
  customers: 'Custom customer report',
  vendors: 'Custom vendor report',
  items: 'Custom product/service report',
};

const tooLarge = (message: string) =>
  new ServiceError(
    REPORT_BUILDER_ERRORS.REPORT_TOO_LARGE,
    message,
    { maxRows: BUILDER_LIMITS.MAX_ROWS },
    HttpStatus.BAD_REQUEST,
  );

export const dateText = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  // A DATE column comes back as local midnight: use local getters (toISOString
  // would shift it a day back east of UTC).
  if (v instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  return String(v).slice(0, 10);
};

/**
 * Evenbooks M7.4d: the custom report builder. Validates a spec, reads rows
 * through the C3 ledger reader (or the contact/item tables) with the compiled
 * filters, and returns the report row model. Read-only: never writes the GL.
 */
@Injectable()
export class ReportBuilderService {
  constructor(
    private readonly reader: LedgerRowsReader,
    private readonly basisService: AccountingBasisService,
    private readonly dimensions: DimensionSettingsService,
    @Inject(ObCustomField.name)
    private readonly fieldModel: TenantModelProxy<typeof ObCustomField>,
    @Inject(ObCustomFieldTarget.name)
    private readonly targetModel: TenantModelProxy<typeof ObCustomFieldTarget>,
    @Inject(ObCustomFieldValue.name)
    private readonly valueModel: TenantModelProxy<typeof ObCustomFieldValue>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
  ) {}

  private async customFields(): Promise<CatalogueCustomField[]> {
    const [fields, targets] = await Promise.all([
      this.fieldModel().query().where('active', true).orderBy('sortOrder'),
      this.targetModel().query(),
    ]);
    return fields.map((f) => ({
      id: f.id,
      name: f.name,
      dataType: f.dataType,
      options: f.options,
      active: Boolean(f.active),
      entityTypes: targets
        .filter((t) => Number(t.fieldId) === Number(f.id))
        .map((t) => t.entityType),
    }));
  }

  /** A catalogue lookup for every source (custom fields read once). */
  public async catalogues(
    ability: AbilityLike | undefined,
  ): Promise<(source: Source) => Catalogue> {
    const custom = await this.customFields();
    const cache = new Map<Source, Catalogue>();
    return (source: Source) => {
      if (!cache.has(source))
        cache.set(
          source,
          buildCatalogue(source, custom, readableEntityTypes(source, ability)),
        );
      return cache.get(source)!;
    };
  }

  /** The field catalogue of a source (GET /ob/reports/custom/fields). */
  public async fields(source: Source, ability: AbilityLike | undefined) {
    const catalogue = (await this.catalogues(ability))(source);
    return {
      source,
      specVersion: 1,
      limits: BUILDER_LIMITS,
      fields: [...catalogue.values()].map((d) => ({
        key: d.key,
        label: d.label,
        type: d.type,
        filterKind: d.filter,
        filterable: d.filter !== 'none',
        groupable: d.groupable,
        aggregations: d.aggregations,
        custom: Boolean(d.customFieldId),
        ...(d.options ? { options: d.options } : {}),
      })),
    };
  }

  /** Validates a spec; throws REPORT_SPEC_INVALID / REPORT_FIELD_UNKNOWN as a 400. */
  public async validate(
    raw: unknown,
    ability: AbilityLike | undefined,
  ): Promise<ReportSpec> {
    const res = validateSpec(raw, await this.catalogues(ability));
    if ('error' in res) {
      throw new ServiceError(
        REPORT_BUILDER_ERRORS[res.error],
        res.message,
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }
    return res.spec;
  }

  /** Runs a validated spec. */
  public async run(
    spec: ReportSpec,
    ability: AbilityLike | undefined,
  ): Promise<ReportResult> {
    const catalogue = (await this.catalogues(ability))(spec.source);
    // Custom field values only of the record types the caller may view.
    const readable = readableEntityTypes(spec.source, ability);
    const rows =
      spec.source === 'transactions'
        ? await this.transactionRows(spec, catalogue, readable)
        : await this.listRows(spec, catalogue, readable);
    try {
      return buildReport(rows.rows, {
        title: spec.title || SOURCE_TITLES[spec.source],
        spec,
        catalogue,
        query: rows.query,
      });
    } catch (err) {
      if (err instanceof ReportTooLargeError) throw tooLarge(err.message);
      throw err;
    }
  }

  private async guard<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (err) {
      if (
        err instanceof KnexTimeoutError ||
        (err as any)?.name === 'KnexTimeoutError'
      ) {
        throw tooLarge(
          `The report took longer than ${BUILDER_LIMITS.TIMEOUT_MS / 1000} seconds. Narrow the date range or add filters.`,
        );
      }
      throw err;
    }
  }

  private fieldsUsed(spec: ReportSpec): Set<string> {
    return new Set([
      ...spec.columns,
      ...spec.groupBy,
      ...spec.sort.map((s) => s.field),
      ...spec.filters.map((f) => f.field),
      ...(spec.pivot
        ? [
            spec.pivot.rowField,
            spec.pivot.columnField,
            spec.pivot.measure ?? '',
          ]
        : []),
    ]);
  }

  // -------------------------------------------------------------------------
  // Transactions (ledger lines)
  // -------------------------------------------------------------------------

  private async transactionRows(
    spec: ReportSpec,
    catalogue: Catalogue,
    readable: string[],
  ) {
    const [accounts, settings] = await Promise.all([
      this.reader.accounts(),
      this.dimensions.getSettings(),
    ]);
    const basis = (await this.basisService.resolve(spec.basis as any)) as Basis;
    const compiled = compileTransactionFilters(spec.filters, catalogue, {
      accounts,
      classCategoryId: settings.classCategoryId,
      locationCategoryId: settings.locationCategoryId,
      customEntityTypes: readable,
    });
    // Computed-field filters run after the read, so read a wider window then cap.
    const limit = compiled.code.length
      ? BUILDER_LIMITS.MAX_ROWS * 4
      : BUILDER_LIMITS.MAX_ROWS;
    const { rows: lines, overflow } = await this.guard(() =>
      this.reader.readForBuilder(
        {
          fromDate: spec.dateRange?.from,
          toDate: spec.dateRange?.to,
          basis,
          accountIds: null,
          dimension: null,
        },
        compiled.apply,
        { limit, timeoutMs: BUILDER_LIMITS.TIMEOUT_MS },
      ),
    );
    if (overflow) throw tooLarge(this.tooManyMessage());

    const used = this.fieldsUsed(spec);
    const tracking = await this.trackingNames(
      lines,
      used,
      settings.classCategoryId,
      settings.locationCategoryId,
    );
    const custom = await this.customValues(
      catalogue,
      used,
      readable,
      lines.map((l) => ({ type: l.referenceType, id: l.referenceId })),
    );
    let rows = lines.map((l) =>
      this.transactionRow(l, accounts, tracking, custom, catalogue, used),
    );
    compiled.code.forEach((filter) => {
      const def = catalogue.get(filter.field)!;
      rows = rows.filter((r) =>
        matchesCodeFilter(
          r.row.values[filter.field] ?? null,
          filter,
          def,
          r.ids[filter.field],
        ),
      );
    });
    if (rows.length > BUILDER_LIMITS.MAX_ROWS)
      throw tooLarge(this.tooManyMessage());
    return {
      rows: rows.map((r) => r.row),
      query: {
        source: 'transactions',
        fromDate: spec.dateRange?.from ?? null,
        toDate: spec.dateRange?.to ?? null,
        basis,
      },
    };
  }

  private tooManyMessage() {
    return `The report has more than ${BUILDER_LIMITS.MAX_ROWS.toLocaleString('en-US')} rows. Narrow the date range or add filters.`;
  }

  private transactionRow(
    l: LedgerRow,
    accounts: Map<number, AccountInfo>,
    tracking: Map<
      number,
      {
        class?: { id: number; name: string };
        location?: { id: number; name: string };
      }
    >,
    custom: Map<string, Map<number, RowValue>>,
    catalogue: Catalogue,
    used: Set<string>,
  ): { row: BuilderRow; ids: Record<string, number | null> } {
    const account = accounts.get(l.accountId);
    const t = tracking.get(l.id) ?? {};
    const values: Record<string, RowValue> = {
      date: l.date,
      month: l.date.slice(0, 7),
      transaction_type: transactionTypeLabel(
        l.referenceType,
        l.transactionType,
      ),
      num: l.transactionNumber || l.referenceNumber || null,
      account: account
        ? account.code
          ? `${account.code} ${account.name}`
          : account.name
        : null,
      account_type: account ? accountTypeLabel(account.accountType) : null,
      contact: l.contactName,
      memo: l.note ?? null,
      class: t.class?.name ?? null,
      location: t.location?.name ?? null,
      debit: l.debit,
      credit: l.credit,
      amount: account
        ? normalAmount(l.debit, l.credit, account.normal)
        : l.debit - l.credit,
      net: l.debit - l.credit,
    };
    const docValues = custom.get(`${l.referenceType}:${l.referenceId}`);
    used.forEach((key) => {
      const def = catalogue.get(key);
      if (def?.customFieldId)
        values[key] = docValues?.get(def.customFieldId) ?? null;
    });
    return {
      row: {
        values,
        link: { referenceType: l.referenceType, referenceId: l.referenceId },
      },
      ids: {
        account: l.accountId,
        contact: l.contactId,
        class: t.class?.id ?? null,
        location: t.location?.id ?? null,
      },
    };
  }

  /** Class/Location option of each ledger line, when the spec uses them. */
  private async trackingNames(
    lines: LedgerRow[],
    used: Set<string>,
    classCategoryId: number | null,
    locationCategoryId: number | null,
  ) {
    const out = new Map<
      number,
      {
        class?: { id: number; name: string };
        location?: { id: number; name: string };
      }
    >();
    const categories = [
      used.has('class') ? classCategoryId : null,
      used.has('location') ? locationCategoryId : null,
    ].filter((id): id is number => !!id);
    if (!categories.length || !lines.length) return out;
    const knex = this.valueModel().knex() as Knex;
    for (const part of chunk(
      lines.map((l) => l.id),
      ID_CHUNK,
    )) {
      const found = (await knex(
        'account_transaction_tracking_categories as trk',
      )
        .join('tracking_category_options as opt', 'opt.id', 'trk.option_id')
        .whereIn('trk.account_transaction_id', part)
        .whereIn('trk.category_id', categories)
        .select(
          'trk.account_transaction_id as lineId',
          'trk.category_id as categoryId',
          'opt.id as optionId',
          'opt.name as name',
        )) as any[];
      found.forEach((f) => {
        const entry = out.get(Number(f.lineId)) ?? {};
        const option = { id: Number(f.optionId), name: String(f.name) };
        if (Number(f.categoryId) === classCategoryId) entry.class = option;
        if (Number(f.categoryId) === locationCategoryId)
          entry.location = option;
        out.set(Number(f.lineId), entry);
      });
    }
    return out;
  }

  /** Custom field values of the records behind the rows: `${entityType}:${id}` → field id → value. */
  private async customValues(
    catalogue: Catalogue,
    used: Set<string>,
    entityTypes: string[],
    records: Array<{ type: string; id: number }>,
  ): Promise<Map<string, Map<number, RowValue>>> {
    const out = new Map<string, Map<number, RowValue>>();
    const defs = [...used]
      .map((k) => catalogue.get(k))
      .filter((d): d is FieldDef => !!d?.customFieldId);
    if (!defs.length || !records.length) return out;
    const byId = new Map(defs.map((d) => [d.customFieldId!, d]));
    const ids = [
      ...new Set(
        records.filter((r) => entityTypes.includes(r.type)).map((r) => r.id),
      ),
    ];
    for (const part of chunk(ids, ID_CHUNK)) {
      const values = await this.valueModel()
        .query()
        .whereIn('fieldId', [...byId.keys()])
        .whereIn('entityType', entityTypes)
        .whereIn('entityId', part);
      values.forEach((v) => {
        const def = byId.get(Number(v.fieldId))!;
        const value: RowValue =
          def.type === 'number'
            ? v.valueNumber === null || v.valueNumber === undefined
              ? null
              : toMilli(v.valueNumber)
            : def.type === 'date'
              ? dateText(v.valueDate)
              : v.valueText || null;
        const key = `${v.entityType}:${v.entityId}`;
        const map = out.get(key) ?? new Map<number, RowValue>();
        map.set(def.customFieldId!, value);
        out.set(key, map);
      });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Customers, vendors, items
  // -------------------------------------------------------------------------

  private async listRows(
    spec: ReportSpec,
    catalogue: Catalogue,
    readable: string[],
  ) {
    const source = spec.source as Exclude<Source, 'transactions'>;
    const compiled = compileListFilters(source, spec.filters, catalogue);
    const columns = LIST_COLUMNS[source];
    const select = ['id', ...new Set(Object.values(columns))];
    const query =
      source === 'items'
        ? this.itemModel().query()
        : this.contactModel()
            .query()
            .where(
              'contactService',
              source === 'customers' ? 'customer' : 'vendor',
            );
    const raw = (await this.guard(
      async () =>
        await (query as any)
          .onBuildKnex((kq: Knex.QueryBuilder) => compiled.apply(kq))
          .select(...select)
          .orderBy('id')
          .limit(BUILDER_LIMITS.MAX_ROWS + 1)
          .timeout(BUILDER_LIMITS.TIMEOUT_MS, { cancel: true }),
    )) as any[];
    if (raw.length > BUILDER_LIMITS.MAX_ROWS)
      throw tooLarge(this.tooManyMessage());

    const entity =
      source === 'items'
        ? 'Item'
        : source === 'customers'
          ? 'Customer'
          : 'Vendor';
    const used = this.fieldsUsed(spec);
    const custom = await this.customValues(
      catalogue,
      used,
      readable.includes(entity) ? [entity] : [],
      raw.map((r) => ({ type: entity, id: r.id })),
    );
    const rows: BuilderRow[] = raw.map((r) => {
      const values: Record<string, RowValue> = {};
      Object.entries(columns).forEach(([key, column]) => {
        const def = catalogue.get(key)!;
        const v = r[column];
        if (key === 'status') values[key] = v ? 'Active' : 'Inactive';
        else if (def.type === 'money' || def.type === 'number')
          values[key] = toMilli(v ?? 0);
        else
          values[key] =
            v === null || v === undefined || v === '' ? null : String(v);
      });
      const docValues = custom.get(`${entity}:${r.id}`);
      used.forEach((key) => {
        const def = catalogue.get(key);
        if (def?.customFieldId)
          values[customFieldKey(def.customFieldId)] =
            docValues?.get(def.customFieldId) ?? null;
      });
      return {
        values,
        link: { referenceType: entity, referenceId: Number(r.id) },
      };
    });
    return { rows, query: { source } };
  }
}
