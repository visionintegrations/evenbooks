import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ClassConstructor } from 'class-transformer';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import {
  CreateManualJournalDto,
  EditManualJournalDto,
} from '@/modules/ManualJournals/dtos/ManualJournal.dto';
import { ExpensesApplication } from '@/modules/Expenses/ExpensesApplication.service';
import {
  CreateExpenseDto,
  EditExpenseDto,
} from '@/modules/Expenses/dtos/Expense.dto';
import { SaleEstimatesApplication } from '@/modules/SaleEstimates/SaleEstimates.application';
import {
  CreateSaleEstimateDto,
  EditSaleEstimateDto,
} from '@/modules/SaleEstimates/dtos/SaleEstimate.dto';
import { SaleReceiptApplication } from '@/modules/SaleReceipts/SaleReceiptApplication.service';
import {
  CreateSaleReceiptDto,
  EditSaleReceiptDto,
} from '@/modules/SaleReceipts/dtos/SaleReceipt.dto';
import { CreditNoteApplication } from '@/modules/CreditNotes/CreditNoteApplication.service';
import {
  CreateCreditNoteDto,
  EditCreditNoteDto,
} from '@/modules/CreditNotes/dtos/CreditNote.dto';
import { ObEntityType } from '../Search/ObEntityTypes';
import { ExternalIdsService } from '../Integrations/ExternalIds.service';
import { toEditDto as validateDto } from '../Integrations/IntegrationsUpsert.service';
import { runGated } from '../Integrations/UpsertGate';
import { OPENING_JOURNAL_NUMBER } from './Migration.constants';
import {
  ImportOptions,
  QboImportService,
  migrationSource,
} from './QboImport.service';
import { readSheetWithSpec } from './qbo/QboSheet';
import { TXN_COLUMNS, TxnResource } from './qbo/QboTxnColumns';
import {
  QTY_SCALE,
  TxnDoc,
  TxnIndex,
  TxnPlannedRow,
  planTxnRows,
} from './qbo/QboTxnPlanner';

export const TXN_ENTITY: Record<TxnResource, ObEntityType> = {
  'journal-entries': 'manual_journal',
  expenses: 'expense',
  estimates: 'estimate',
  'sales-receipts': 'receipt',
  'credit-memos': 'credit_note',
};

/** Table and number column of each type, for number collisions (tenant knex maps camelCase). */
const NUMBER_COLUMN: Partial<Record<TxnResource, [string, string]>> = {
  'journal-entries': ['manualJournals', 'journalNumber'],
  estimates: ['salesEstimates', 'estimateNumber'],
  'sales-receipts': ['salesReceipts', 'receiptNumber'],
  'credit-memos': ['creditNotes', 'creditNoteNumber'],
};

/** Cents and quantity units to the engine's numbers (exact: integer / power of ten). */
const amount = (cents: number) => cents / 100;
const quantity = (units: number) => units / 10 ** QTY_SCALE;

const idOf = (record: any): number =>
  typeof record === 'number' ? record : Number(record?.id);

const errorOf = (e: any) => ({
  code:
    e?.errorType ||
    e?.response?.errors?.[0]?.type ||
    e?.response?.error ||
    e?.code ||
    'IMPORT_ROW_FAILED',
  message:
    e?.message ||
    (Array.isArray(e?.response?.message)
      ? e.response.message.join('; ')
      : String(e)),
});

interface Ops {
  create: () => Promise<number>;
  edit: (id: number) => Promise<unknown>;
}

/**
 * Evenbooks M8 G38: imports journal entries, expenses, estimates, sales receipts and credit memos from a
 * file through the engine's own create/edit commands (resolved like TxnEngineBindings, so no engine module
 * exports change), idempotent by A6 external id. See docs/evenbooks/design/m8-g38-import.md.
 */
@Injectable()
export class QboTxnImportService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly externalIds: ExternalIdsService,
    private readonly qboImport: QboImportService,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly cls?: ClsService,
  ) {}

  private db() {
    return this.tenantKnex();
  }

  private gate = <T>(work: () => Promise<T>): Promise<T> =>
    runGated(this.cls?.get<string>('organizationId'), work);

  private async engine<T>(type: ClassConstructor<T>): Promise<T> {
    try {
      return this.moduleRef.get(type, { strict: false });
    } catch {
      return this.moduleRef.resolve(type, ContextIdFactory.create(), {
        strict: false,
      });
    }
  }

  async buildIndex(resource: TxnResource, source: string): Promise<TxnIndex> {
    const sales =
      resource === 'estimates' ||
      resource === 'sales-receipts' ||
      resource === 'credit-memos';
    const needsVendors =
      resource === 'journal-entries' || resource === 'expenses';
    const needsCustomers = resource !== 'expenses';
    const numberCol = NUMBER_COLUMN[resource];
    const numbers = numberCol
      ? await this.db()(numberCol[0])
          .whereNotNull(numberCol[1])
          .select('id', `${numberCol[1]} as number`)
      : [];
    const opening = await this.db()('manualJournals')
      .where('journalNumber', OPENING_JOURNAL_NUMBER)
      .first('date');
    const items = sales
      ? await this.db()('items').select('id', 'name', 'sellable', 'active')
      : [];
    const inactiveAccounts = new Set(
      (await this.db()('accounts').where('active', false).select('id')).map(
        (r: any) => r.id,
      ),
    );
    const accounts = (await this.qboImport.loadAccounts()).map((a) => ({
      ...a,
      active: !inactiveAccounts.has(a.id),
    }));
    return {
      links: await this.qboImport.links(TXN_ENTITY[resource], source),
      accounts,
      customers: needsCustomers
        ? await this.qboImport.loadContacts('customer')
        : [],
      vendors: needsVendors ? await this.qboImport.loadContacts('vendor') : [],
      items: items.map((i: any) => ({
        id: i.id,
        name: i.name,
        sellable: Boolean(i.sellable),
        active:
          i.active === undefined || i.active === null
            ? true
            : Boolean(i.active),
      })),
      documentNumbers: new Map(
        numbers.map((r: any) => [String(r.number).trim().toLowerCase(), r.id]),
      ),
      openingBalanceDate: opening?.date ? toYmd(opening.date) : null,
    };
  }

  async plan(resource: TxnResource, buffer: Buffer, options: ImportOptions) {
    const source = migrationSource(options.source);
    const sheet = readSheetWithSpec(TXN_COLUMNS[resource], buffer);
    if (sheet.missing.length) {
      throw new ServiceError(
        'IMPORT_COLUMNS_MISSING',
        `The file has no ${sheet.missing.join(', ')} column.`,
        { missing: sheet.missing, columns: sheet.columns },
      );
    }
    const index = await this.buildIndex(resource, source);
    return { source, sheet, rows: planTxnRows(resource, sheet.rows, index) };
  }

  private summary(
    resource: TxnResource,
    source: string,
    rows: TxnPlannedRow[],
  ) {
    const errorRows = rows.filter((r) => r.errors.length).length;
    return {
      resource,
      source,
      totalRows: rows.length,
      validRows: rows.length - errorRows,
      errorRows,
      rows: rows.map((r) => ({
        row: r.row,
        rows: r.rows,
        key: r.key,
        action: r.action,
        entityId: r.entityId ?? null,
        errors: r.errors,
        warnings: r.warnings,
        data: r.data,
      })),
    };
  }

  async dryRun(resource: TxnResource, buffer: Buffer, options: ImportOptions) {
    const { source, sheet, rows } = await this.plan(resource, buffer, options);
    return { ...this.summary(resource, source, rows), columns: sheet.columns };
  }

  async commit(resource: TxnResource, buffer: Buffer, options: ImportOptions) {
    const { source, rows } = await this.plan(resource, buffer, options);
    const invalid = rows.filter((r) => r.errors.length);
    if (invalid.length && !options.skipInvalid) {
      throw new ServiceError(
        'IMPORT_VALIDATION_FAILED',
        `${invalid.length} of ${rows.length} transactions have errors. Fix them, or commit with skip_invalid to import the valid ones only.`,
        this.summary(resource, source, rows),
        HttpStatus.BAD_REQUEST,
      );
    }
    const counts = { created: 0, updated: 0, matched: 0, failed: 0 };
    const results: any[] = [];
    for (const r of rows.filter((x) => !x.errors.length)) {
      try {
        const ops = await this.buildOps(resource, r.doc);
        const result = await this.externalIds.upsert(
          { entityType: TXN_ENTITY[resource], source, externalId: r.key },
          ops,
          this.gate,
        );
        counts[result.created ? 'created' : 'updated']++;
        results.push({
          row: r.row,
          key: r.key,
          action: result.created ? 'create' : 'update',
          id: result.id,
        });
      } catch (e) {
        counts.failed++;
        results.push({
          row: r.row,
          key: r.key,
          action: r.action,
          id: null,
          error: errorOf(e),
        });
      }
    }
    return {
      resource,
      source,
      totalRows: rows.length,
      skipped: invalid.length,
      ...counts,
      rows: results,
    };
  }

  /** The engine create/edit pair for one planned transaction. */
  async buildOps(resource: TxnResource, d: TxnDoc): Promise<Ops> {
    const pair = async <A, C extends object, E extends object>(
      app: ClassConstructor<A>,
      createDto: ClassConstructor<C>,
      editDto: ClassConstructor<E>,
      body: object,
      create: (a: A, dto: C) => Promise<any>,
      edit: (a: A, id: number, dto: E) => Promise<any>,
    ): Promise<Ops> => {
      const service = await this.engine(app);
      return {
        create: async () =>
          idOf(await create(service, await validateDto(createDto, body))),
        edit: async (id) => edit(service, id, await validateDto(editDto, body)),
      };
    };
    const itemEntries = () =>
      d.lines.map((l, i) => ({
        index: i + 1,
        itemId: l.itemId,
        quantity: quantity(l.qtyUnits),
        rate: amount(l.rateCents),
        ...(l.description ? { description: l.description } : {}),
      }));
    switch (resource) {
      case 'journal-entries':
        return pair(
          ManualJournalsApplication,
          CreateManualJournalDto,
          EditManualJournalDto,
          {
            date: d.date,
            journalNumber: d.number,
            ...(d.memo ? { description: d.memo } : {}),
            publish: true,
            entries: d.lines.map((l, i) => ({
              index: i + 1,
              accountId: l.accountId,
              debit: amount(l.debitCents),
              credit: amount(l.creditCents),
              ...(l.contactId ? { contactId: l.contactId } : {}),
              ...(l.description ? { note: l.description } : {}),
            })),
          },
          (a, dto) => a.createManualJournal(dto),
          (a, id, dto) => a.editManualJournal(id, dto),
        );
      case 'expenses':
        return pair(
          ExpensesApplication,
          CreateExpenseDto,
          EditExpenseDto,
          {
            paymentDate: d.date,
            paymentAccountId: d.paymentAccountId,
            ...(d.number ? { referenceNo: d.number } : {}),
            ...(d.payeeId ? { payeeId: d.payeeId } : {}),
            ...(d.memo ? { description: d.memo } : {}),
            publish: true,
            categories: d.lines.map((l, i) => ({
              index: i + 1,
              expenseAccountId: l.accountId,
              amount: amount(l.amountCents),
              ...(l.description ? { description: l.description } : {}),
            })),
          },
          (a, dto) => a.createExpense(dto),
          (a, id, dto) => a.editExpense(id, dto),
        );
      case 'estimates':
        return pair(
          SaleEstimatesApplication,
          CreateSaleEstimateDto,
          EditSaleEstimateDto,
          {
            customerId: d.customerId,
            estimateDate: d.date,
            expirationDate: d.expirationDate || d.date,
            estimateNumber: d.number,
            delivered: true,
            ...(d.memo ? { note: d.memo } : {}),
            entries: itemEntries(),
          },
          (a, dto) => a.createSaleEstimate(dto),
          (a, id, dto) => a.editSaleEstimate(id, dto),
        );
      case 'sales-receipts':
        return pair(
          SaleReceiptApplication,
          CreateSaleReceiptDto,
          EditSaleReceiptDto,
          {
            customerId: d.customerId,
            receiptDate: d.date,
            receiptNumber: d.number,
            depositAccountId: d.depositAccountId,
            closed: true,
            ...(d.memo ? { receiptMessage: d.memo } : {}),
            entries: itemEntries(),
          },
          (a, dto) => a.createSaleReceipt(dto),
          (a, id, dto) => a.editSaleReceipt(id, dto),
        );
      case 'credit-memos':
        return pair(
          CreditNoteApplication,
          CreateCreditNoteDto,
          EditCreditNoteDto,
          {
            customerId: d.customerId,
            creditNoteDate: d.date,
            creditNoteNumber: d.number,
            open: true,
            ...(d.memo ? { note: d.memo } : {}),
            entries: itemEntries(),
          },
          (a, dto) => a.createCreditNote(dto),
          (a, id, dto) => a.editCreditNote(id, dto),
        );
    }
  }
}

function toYmd(value: unknown): string {
  if (value instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}
