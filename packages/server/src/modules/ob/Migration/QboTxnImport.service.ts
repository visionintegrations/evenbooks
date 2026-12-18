import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ClassConstructor } from 'class-transformer';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import { AutoIncrementManualJournal } from '@/modules/ManualJournals/commands/AutoIncrementManualJournal.service';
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
import { PaymentReceivesApplication } from '@/modules/PaymentReceived/PaymentReceived.application';
import {
  CreatePaymentReceivedDto,
  EditPaymentReceivedDto,
} from '@/modules/PaymentReceived/dtos/PaymentReceived.dto';
import { BillPaymentsApplication } from '@/modules/BillPayments/BillPaymentsApplication.service';
import {
  CreateBillPaymentDto,
  EditBillPaymentDto,
} from '@/modules/BillPayments/dtos/BillPayment.dto';
import { VendorCreditsApplicationService } from '@/modules/VendorCredit/VendorCreditsApplication.service';
import {
  CreateVendorCreditDto,
  EditVendorCreditDto,
} from '@/modules/VendorCredit/dtos/VendorCredit.dto';
import { CreditNoteApplyToInvoices } from '@/modules/CreditNotesApplyInvoice/commands/CreditNoteApplyToInvoices.service';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { FeaturesManager } from '@/modules/Features/FeaturesManager';
import { Features } from '@/common/types/Features';
import { normalizeTrackingCategoryModules } from '@/modules/TrackingCategories/utils';
import { ObEntityType } from '../Search/ObEntityTypes';
import { ExternalIdsService } from '../Integrations/ExternalIds.service';
import { toEditDto as validateDto } from '../Integrations/IntegrationsUpsert.service';
import { runGated } from '../Integrations/UpsertGate';
import { OPENING_JOURNAL_NUMBER } from './Migration.constants';
// Slice 4: the FX module's own request check and rate lookup (resolved with ModuleRef, never copied).
import { FxRequestCheckService } from '../Fx/FxRequestCheck.service';
import { ExchangeRateResolver } from '../Fx/ExchangeRateResolver.service';
import { DOCUMENT_ROUTES, DocumentRule, readField } from '../Fx/fx-routes';
import {
  EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING,
  findGainLossAccount,
} from '../Fx/fx-gain-loss-account';
import { homeCents, normalizeRateInput } from '../Fx/fx-money';
import {
  ImportOptions,
  QboImportService,
  migrationSource,
} from './QboImport.service';
import { readSheetWithSpec } from './qbo/QboSheet';
import { RowError } from './qbo/QboRows';
import {
  TXN_COLUMNS,
  TxnResource,
  isPaymentTxn,
  isSalesTxn,
} from './qbo/QboTxnColumns';
import {
  OpenDoc,
  QTY_SCALE,
  TrackingIndex,
  TxnDoc,
  TxnIndex,
  TxnPlannedRow,
  importJournalNumber,
  planTxnRows,
} from './qbo/QboTxnPlanner';

/** Slice 2/3: the documents a payment pays or a credit applies to. */
const DOC_SIDE: Partial<Record<TxnResource, 'invoice' | 'bill'>> = {
  'payments-received': 'invoice',
  'bill-payments': 'bill',
  'credit-memos': 'invoice',
  'vendor-credits': 'bill',
};

export const TXN_ENTITY: Record<TxnResource, ObEntityType> = {
  'journal-entries': 'manual_journal',
  expenses: 'expense',
  estimates: 'estimate',
  'sales-receipts': 'receipt',
  'credit-memos': 'credit_note',
  'payments-received': 'payment_received',
  'bill-payments': 'bill_payment',
  'vendor-credits': 'vendor_credit',
};

/** Slice 2: a commit stops starting transactions after this long and returns next_batch_start. */
export const COMMIT_BUDGET_MS = 20_000;

const toCents = (v: unknown) => Math.round(Number(v || 0) * 100);

/**
 * Due amount of an invoice or bill in cents, mirroring the engine's dueAmount getter: total (base less
 * discount, plus adjustment, plus exclusive tax) less payments, write-offs (invoices) and credits.
 */
export function dueCentsOf(row: any, base: unknown): number {
  const baseCents = toCents(base);
  const discount =
    row.discountType === 'amount'
      ? toCents(row.discount)
      : Math.round((baseCents * Number(row.discount || 0)) / 100);
  const tax = row.isInclusiveTax ? 0 : toCents(row.taxAmountWithheld);
  const total = baseCents - discount + toCents(row.adjustment) + tax;
  const settled =
    toCents(row.paymentAmount) +
    toCents(row.writtenoffAmount) +
    toCents(row.creditedAmount);
  return Math.max(total - settled, 0);
}

/** Table and number column of each type, for number collisions (tenant knex maps camelCase). */
const NUMBER_COLUMN: Partial<Record<TxnResource, [string, string]>> = {
  'journal-entries': ['manualJournals', 'journalNumber'],
  estimates: ['salesEstimates', 'estimateNumber'],
  'sales-receipts': ['salesReceipts', 'receiptNumber'],
  'credit-memos': ['creditNotes', 'creditNoteNumber'],
  'payments-received': ['paymentReceives', 'paymentReceiveNo'],
  'bill-payments': ['billsPayments', 'paymentNumber'],
  'vendor-credits': ['vendorCredits', 'vendorCreditNumber'],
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

/** Slice 4: how far a credit's applications got (CREDIT_APPLY_FAILED reports a partial count). */
interface ApplyProgress {
  applied: number[];
  total: number;
  failedRow?: number;
}

interface Ops {
  create: () => Promise<number>;
  edit: (id: number) => Promise<unknown>;
}

/**
 * Evenbooks M8 G38: imports journal entries, expenses, estimates, sales receipts and credit memos from a
 * file through the engine's own create/edit commands (resolved like TxnEngineBindings, so no engine module
 * exports change), idempotent by A6 external id. See docs/evenbooks/design/m8-g38-import.md.
 */
/** A rate read back from a checked body: a decimal string as is, a number at 9 dp (never `String(5e-7)`). */
const rateText = (value: unknown): string | null =>
  typeof value === 'number'
    ? Number.isFinite(value)
      ? normalizeRateInput(value.toFixed(9))
      : null
    : normalizeRateInput(value);

/** The file column of a CURRENCY_MISMATCH from the FX check (it names the API field). */
const mismatchColumn = (apiField: unknown): string => {
  switch (apiField) {
    case 'deposit_account_id':
      return 'depositAccount';
    case 'payment_account_id':
      return 'paymentAccount';
    case 'entries':
      return 'doc';
    default:
      return 'currency';
  }
};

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

  /** Whether a manual journal already has this number. */
  async journalNumberTaken(number: string): Promise<boolean> {
    const row = await this.db()('manualJournals')
      .where('journalNumber', number)
      .first('id');
    return Boolean(row);
  }

  /**
   * The number of a new journal the file gives none: the engine's next journal number when its
   * auto-numbering is on (the engine then advances it, as for the journal form), else, or when that
   * number is already used, the stable `importJournalNumber(key)`. The engine itself refuses a journal
   * without a number (MANUAL_JOURNAL_NO_REQUIRED).
   */
  private async newJournalNumber(key: string): Promise<string> {
    const auto = await this.engine(AutoIncrementManualJournal);
    const next = String((await auto.getNextJournalNumber()) || '').trim();
    if (next && !(await this.journalNumberTaken(next))) return next;
    // Slice 3: the fallback is checked too, so a taken IMP- number fails the row with a clear code.
    const fallback = importJournalNumber(key);
    if (await this.journalNumberTaken(fallback)) {
      throw new ServiceError(
        'DOCUMENT_NUMBER_EXISTS',
        `Number ${fallback} is already used by a journal entry that was not imported from this source.`,
      );
    }
    return fallback;
  }

  /** Overridable in tests. */
  commitBudgetMs = COMMIT_BUDGET_MS;

  async buildIndex(resource: TxnResource, source: string): Promise<TxnIndex> {
    const sales = isSalesTxn(resource);
    const needsVendors = [
      'journal-entries',
      'expenses',
      'bill-payments',
      'vendor-credits',
    ].includes(resource);
    const needsCustomers = ![
      'expenses',
      'bill-payments',
      'vendor-credits',
    ].includes(resource);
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
      ? await this.db()('items').select(
          'id',
          'name',
          'sellable',
          'purchasable',
          'active',
        )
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
    const links = await this.qboImport.links(TXN_ENTITY[resource], source);
    const side = DOC_SIDE[resource];
    const journalAuto =
      resource === 'journal-entries'
        ? Boolean(
            await (
              await this.engine(AutoIncrementManualJournal)
            ).autoIncrementEnabled(),
          )
        : undefined;
    // Slice 4: currencies (expenses are left to their own guard) and refunds of linked credits.
    const currencies =
      resource === 'expenses' ? {} : await this.currencyIndex();
    const refundedByLinked =
      resource === 'credit-memos' || resource === 'vendor-credits'
        ? await this.refunds(resource, links)
        : undefined;
    return {
      links,
      ...currencies,
      ...(refundedByLinked ? { refundedByLinked } : {}),
      ...(side ? await this.paymentIndex(resource, side, links) : {}),
      ...(sales ? await this.taxIndex() : {}),
      ...(isPaymentTxn(resource) ? {} : { tracking: await this.tracking() }),
      ...(resource === 'journal-entries'
        ? {
            journalAutoNumber: journalAuto,
            // Slice 3: the dry run reserves auto-numbers from the engine's next number.
            ...(journalAuto
              ? {
                  journalNextNumber: String(
                    (await (
                      await this.engine(AutoIncrementManualJournal)
                    ).getNextJournalNumber()) || '',
                  ).trim(),
                }
              : {}),
          }
        : {}),
      accounts,
      customers: needsCustomers
        ? await this.qboImport.loadContacts('customer')
        : [],
      vendors: needsVendors ? await this.qboImport.loadContacts('vendor') : [],
      items: items.map((i: any) => ({
        id: i.id,
        name: i.name,
        sellable: Boolean(i.sellable),
        purchasable: Boolean(i.purchasable),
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

  /** Slice 4: the home currency and the contacts / accounts that have a currency set. */
  private async currencyIndex(): Promise<
    Pick<TxnIndex, 'baseCurrency' | 'contactCurrencies' | 'accountCurrencies'>
  > {
    const resolver = await this.engine(ExchangeRateResolver);
    const base = (await resolver.baseCurrency()) || undefined;
    const byId = (rows: any[]) =>
      new Map<number, string>(
        rows
          .filter((r) => r.currencyCode)
          .map((r) => [r.id, String(r.currencyCode).toUpperCase()]),
      );
    return {
      baseCurrency: base,
      contactCurrencies: byId(
        await this.db()('contacts')
          .whereNotNull('currencyCode')
          .select('id', 'currencyCode'),
      ),
      accountCurrencies: byId(
        await this.db()('accounts')
          .whereNotNull('currencyCode')
          .select('id', 'currencyCode'),
      ),
    };
  }

  /** Slice 4: cents refunded from each linked credit memo / vendor credit. */
  private async refunds(
    resource: 'credit-memos' | 'vendor-credits',
    links: Map<string, number>,
  ): Promise<Map<number, number>> {
    const ids = [...new Set(links.values())];
    if (!ids.length) return new Map();
    const rows = await this.db()(
      resource === 'credit-memos' ? 'creditNotes' : 'vendorCredits',
    )
      .whereIn('id', ids)
      .select('id', 'refundedAmount');
    return new Map(
      (rows as any[]).map((r) => [r.id, toCents(r.refundedAmount)]),
    );
  }

  /**
   * Slice 4: foreign-currency payments. Each valid payment's engine body goes through the FX module's request
   * check, exactly as on the public payments-received / bill-payments routes: currency mismatches, rate
   * validation, and the rate default (the file's rate, the stored rate on an unchanged re-import, else the
   * stored rate for the date). The rate it settles on is what the commit sends.
   */
  async checkPaymentCurrencies(
    resource: TxnResource,
    rows: TxnPlannedRow[],
  ): Promise<void> {
    if (!isPaymentTxn(resource)) return;
    const valid = rows.filter((r) => !r.errors.length && r.doc);
    if (!valid.length) return;
    const fx = await this.engine(FxRequestCheckService);
    const resolver = await this.engine(ExchangeRateResolver);
    const base = ((await resolver.baseCurrency()) || '').toUpperCase();
    const rule: DocumentRule = {
      kind: 'document',
      ...DOCUMENT_ROUTES[resource],
      idParam: 'id',
    };
    let gainLossAccount: boolean | undefined;
    for (const r of valid) {
      const d = r.doc as TxnDoc;
      const body: Record<string, any> = this.paymentBody(resource, {
        ...d,
        exchangeRate: 1,
      });
      if (d.fileExchangeRate) body.exchangeRate = d.fileExchangeRate;
      else delete body.exchangeRate;
      const fail = (error: RowError) => {
        r.errors.push(error);
        r.action = null;
        r.doc = undefined;
      };
      try {
        await fx.apply(
          rule,
          body,
          r.entityId !== undefined ? { id: r.entityId } : {},
        );
      } catch (e: any) {
        // Only the check's own refusals become row errors; anything else (a DB error) is not a rate problem.
        if (!(e instanceof ServiceError)) throw e;
        const payload: any = e.payload || {};
        const mismatch = e.errorType === 'CURRENCY_MISMATCH';
        fail({
          code: e.errorType || 'INVALID_EXCHANGE_RATE',
          message: e.message || String(e),
          ...(mismatch
            ? {
                // The file column the preview highlights, not the API field name.
                field: mismatchColumn(payload.field),
                details: {
                  field: payload.field,
                  currency_code: payload.currencyCode,
                  allowed: payload.allowed,
                },
              }
            : {}),
        });
        continue;
      }
      const ccy = d.currencyCode || base;
      const foreign = !!base && ccy !== base;
      // Never default a foreign payment to rate 1: take the rate text from the file, else from what the
      // check settled on (written back as a number, so read it at 9 dp: String(5e-7) is not a decimal).
      const rate = foreign
        ? d.fileExchangeRate
          ? normalizeRateInput(d.fileExchangeRate)
          : rateText(readField(body, 'exchangeRate'))
        : '1';
      if (!rate) {
        fail(
          d.fileExchangeRate
            ? {
                code: 'INVALID_EXCHANGE_RATE',
                message:
                  'The exchange rate must be greater than 0 with at most 9 decimals.',
                field: 'exchangeRate',
              }
            : {
                code: 'EXCHANGE_RATE_REQUIRED',
                message: `No ${ccy} exchange rate for this payment. Add an Exchange rate column or store a rate for the date.`,
                field: 'exchangeRate',
              },
        );
        continue;
      }
      if (foreign) {
        if (gainLossAccount === undefined) {
          gainLossAccount = Boolean(await findGainLossAccount(this.db()));
        }
        if (!gainLossAccount) {
          fail({
            code: EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING,
            message:
              'The Exchange Gain or Loss account is missing. Restore it in the chart of accounts before importing foreign-currency payments.',
          });
          continue;
        }
      }
      d.exchangeRate = Number(rate);
      let rateSource: string = foreign ? 'resolved' : 'home';
      let rateDate: string | null = null;
      if (foreign && d.fileExchangeRate) rateSource = 'file';
      else if (foreign) {
        const detail = await resolver
          .resolveDetail(ccy, d.date)
          .catch(() => null);
        if (detail && detail.rate === rate) rateDate = detail.rateDate;
        else if (r.entityId !== undefined) rateSource = 'kept';
      }
      Object.assign(r.data, {
        currencyCode: ccy,
        exchangeRate: rate,
        rateSource,
        ...(rateDate ? { rateDate } : {}),
        homeTotalCents: Number(homeCents(amount(d.totalCents), rate)),
      });
    }
  }

  /**
   * Slice 2: payable invoices or bills with their due amounts, and what linked payments apply today.
   * Slice 3: the same for credit memos (invoices) and vendor credits (bills), from their applications.
   */
  private async paymentIndex(
    resource: TxnResource,
    side: 'invoice' | 'bill',
    links: Map<string, number>,
  ): Promise<Pick<TxnIndex, 'openDocs' | 'appliedByLinked'>> {
    const received = side === 'invoice';
    const common = [
      'id',
      'discount',
      'discountType',
      'adjustment',
      'isInclusiveTax',
      'taxAmountWithheld',
      'paymentAmount',
      'creditedAmount',
    ];
    const rows = received
      ? await this.db()('salesInvoices').select(
          ...common,
          'invoiceNo as number',
          'customerId as contactId',
          'balance as base',
          'writtenoffAmount',
          'deliveredAt as payableAt',
        )
      : await this.db()('bills').select(
          ...common,
          'billNumber as number',
          'vendorId as contactId',
          'amount as base',
          'openedAt as payableAt',
        );
    const openDocs: OpenDoc[] = rows
      .filter((r: any) => r.number !== null && r.number !== undefined)
      .map((r: any) => ({
        id: r.id,
        number: String(r.number).trim(),
        contactId: r.contactId,
        dueCents: dueCentsOf(r, r.base),
        payable: Boolean(r.payableAt),
      }));
    const ids = [...new Set(links.values())];
    const entries = !ids.length
      ? []
      : resource === 'credit-memos'
        ? await this.db()('creditNoteAppliedInvoice')
            .whereIn('creditNoteId', ids)
            .select(
              'creditNoteId as paymentId',
              'invoiceId as docId',
              'amount as paymentAmount',
            )
        : resource === 'vendor-credits'
          ? await this.db()('vendorCreditAppliedBill')
              .whereIn('vendorCreditId', ids)
              .select(
                'vendorCreditId as paymentId',
                'billId as docId',
                'amount as paymentAmount',
              )
          : received
            ? await this.db()('paymentReceivesEntries')
                .whereIn('paymentReceiveId', ids)
                .select(
                  'paymentReceiveId as paymentId',
                  'invoiceId as docId',
                  'paymentAmount',
                )
            : await this.db()('billsPaymentsEntries')
                .whereIn('billPaymentId', ids)
                .select(
                  'billPaymentId as paymentId',
                  'billId as docId',
                  'paymentAmount',
                );
    const appliedByLinked = new Map<number, Map<number, number>>();
    for (const e of entries as any[]) {
      const m = appliedByLinked.get(e.paymentId) || new Map<number, number>();
      m.set(e.docId, (m.get(e.docId) || 0) + toCents(e.paymentAmount));
      appliedByLinked.set(e.paymentId, m);
    }
    return { openDocs, appliedByLinked };
  }

  /** Slice 2: tax rates, read only when sales tax is on (the engine ignores line tax rates otherwise). */
  private async taxIndex(): Promise<
    Pick<TxnIndex, 'taxRates' | 'salesTaxEnabled'>
  > {
    const features = await this.engine(FeaturesManager);
    const salesTaxEnabled = Boolean(
      await features.accessible(Features.SALES_TAX),
    );
    if (!salesTaxEnabled) return { salesTaxEnabled, taxRates: [] };
    const rates = await this.db()('taxRates').select(
      'id',
      'code',
      'name',
      'active',
    );
    return {
      salesTaxEnabled,
      taxRates: rates.map((r: any) => ({
        id: r.id,
        code: String(r.code ?? ''),
        name: String(r.name ?? ''),
        active: r.active === undefined || r.active === null || !!r.active,
      })),
    };
  }

  /** Slice 2: tracking categories (Class, Location) with their options and modules. */
  private async tracking(): Promise<TrackingIndex[]> {
    const categories = await this.db()('trackingCategories').select(
      'id',
      'name',
      'active',
      'modules',
    );
    const active = categories.filter(
      (c: any) => c.active !== 0 && c.active !== false,
    );
    if (!active.length) return [];
    const options = await this.db()('trackingCategoryOptions')
      .whereIn(
        'categoryId',
        active.map((c: any) => c.id),
      )
      .select('id', 'categoryId', 'name', 'active');
    return active.map((c: any) => {
      let modules = c.modules;
      if (typeof modules === 'string') {
        try {
          modules = JSON.parse(modules);
        } catch {
          modules = null;
        }
      }
      return {
        id: c.id,
        name: String(c.name),
        modules: normalizeTrackingCategoryModules(modules) as string[],
        options: options
          .filter((o: any) => o.categoryId === c.id)
          .map((o: any) => ({
            id: o.id,
            name: String(o.name),
            active: o.active !== 0 && o.active !== false,
          })),
      };
    });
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
    const rows = planTxnRows(resource, sheet.rows, index, sheet.columns);
    await this.checkPaymentCurrencies(resource, rows);
    return { source, sheet, rows };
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
    // Slice 4: applyFailed = credits posted whose applications did not all go through (not in `failed`).
    const counts = {
      created: 0,
      updated: 0,
      matched: 0,
      failed: 0,
      applyFailed: 0,
    };
    const results: any[] = [];
    // Slice 2: large files are committed in time-boxed batches; the caller resumes at next_batch_start.
    const batchStart = Math.max(0, Math.floor(Number(options.batchStart) || 0));
    const started = Date.now();
    let nextBatchStart: number | null = null;
    for (let i = batchStart; i < rows.length; i++) {
      if (i > batchStart && Date.now() - started >= this.commitBudgetMs) {
        nextBatchStart = i;
        break;
      }
      const r = rows[i];
      if (r.errors.length) continue;
      try {
        const ops = await this.buildOps(resource, r.doc, r.key);
        const result = await this.externalIds.upsert(
          { entityType: TXN_ENTITY[resource], source, externalId: r.key },
          ops,
          this.gate,
        );
        counts[result.created ? 'created' : 'updated']++;
        // Slice 3: credits are applied after the credit is posted; a failure leaves the credit posted.
        const progress: ApplyProgress = { applied: [], total: 0 };
        const applyError = await this.applyCredits(
          resource,
          result.id,
          r.doc,
          progress,
        )
          .then(() => null)
          .catch((e) => ({
            code: 'CREDIT_APPLY_FAILED',
            message: `The credit was imported but applied ${progress.applied.length} of ${progress.total}${
              progress.applied.length
                ? ` (row${progress.applied.length > 1 ? 's' : ''} ${progress.applied.join(', ')})`
                : ''
            }; row ${progress.failedRow ?? '?'}: ${errorOf(e).message}`,
            details: {
              applied: progress.applied.length,
              total: progress.total,
              failed_row: progress.failedRow ?? null,
            },
          }));
        if (applyError) counts.applyFailed++;
        results.push({
          row: r.row,
          key: r.key,
          action: result.created ? 'create' : 'update',
          id: result.id,
          ...(applyError ? { error: applyError } : {}),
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
      batchStart,
      nextBatchStart,
    };
  }

  /**
   * Slice 3: applies a credit memo (vendor credit) to the invoices (bills) the file names, through the
   * engine's apply commands, one document per call. Re-reads what the credit applies now: an equal amount is
   * left alone, a missing one is applied, a different one is refused (the dry run reports it first).
   */
  async applyCredits(
    resource: TxnResource,
    creditId: number,
    d: TxnDoc,
    progress: ApplyProgress = { applied: [], total: 0 },
  ) {
    const apps = d.applications || [];
    progress.total = apps.length;
    if (!apps.length) return;
    const memo = resource === 'credit-memos';
    const applied = await this.creditApplied(memo, creditId);
    for (const a of apps) {
      progress.failedRow = a.row;
      const already = applied.get(a.docId) || 0;
      if (already === a.amountCents) {
        progress.applied.push(a.row);
        continue;
      }
      if (already) {
        throw new ServiceError(
          'CREDIT_APPLICATION_CHANGED',
          `Row ${a.row}: the credit already applies ${(already / 100).toFixed(2)} to this document.`,
        );
      }
      if (memo) {
        const service = await this.engine(CreditNoteApplyToInvoices);
        await this.gate(() =>
          service.applyCreditNoteToInvoices(creditId, {
            entries: [{ invoiceId: a.docId, amount: amount(a.amountCents) }],
          }),
        );
      } else {
        const service = await this.engine(ApplyVendorCreditToBillsService);
        await this.gate(() =>
          service.applyVendorCreditToBills(creditId, {
            entries: [{ billId: a.docId, amount: amount(a.amountCents) }],
          }),
        );
      }
      progress.applied.push(a.row);
    }
    progress.failedRow = undefined;
  }

  /** What a credit memo (vendor credit) applies today: invoice (bill) id -> cents. */
  async creditApplied(
    memo: boolean,
    creditId: number,
  ): Promise<Map<number, number>> {
    const current = memo
      ? await this.db()('creditNoteAppliedInvoice')
          .where('creditNoteId', creditId)
          .select('invoiceId as docId', 'amount')
      : await this.db()('vendorCreditAppliedBill')
          .where('vendorCreditId', creditId)
          .select('billId as docId', 'amount');
    const applied = new Map<number, number>();
    for (const c of current as any[]) {
      applied.set(c.docId, (applied.get(c.docId) || 0) + toCents(c.amount));
    }
    return applied;
  }

  /**
   * The engine body of a payment received / bill payment. Slice 4: always with an explicit exchange rate (the
   * one the FX check settled on in the plan), so the engine DTO's default of 1 never applies.
   */
  paymentBody(resource: 'payments-received' | 'bill-payments', d: TxnDoc) {
    if (d.exchangeRate === undefined) {
      throw new ServiceError(
        'EXCHANGE_RATE_REQUIRED',
        'The payment has no exchange rate; run it through the import plan first.',
      );
    }
    // Bill payment entries have no index column; payment received entries do. Slice 3: lines without an
    // invoice (bill) are the unapplied part, carried by the payment amount only.
    const received = resource === 'payments-received';
    const entries = d.lines
      .filter((l) => l.docId !== undefined)
      .map((l, i) => ({
        ...(received
          ? { index: i + 1, invoiceId: l.docId }
          : { billId: l.docId }),
        paymentAmount: amount(l.amountCents),
      }));
    return received
      ? {
          customerId: d.customerId,
          paymentDate: d.date,
          depositAccountId: d.depositAccountId,
          amount: amount(d.totalCents),
          exchangeRate: d.exchangeRate,
          ...(d.number ? { paymentReceiveNo: d.number } : {}),
          ...(d.referenceNo ? { referenceNo: d.referenceNo } : {}),
          ...(d.memo ? { statement: d.memo } : {}),
          entries,
        }
      : {
          vendorId: d.vendorId,
          paymentDate: d.date,
          paymentAccountId: d.paymentAccountId,
          amount: amount(d.totalCents),
          exchangeRate: d.exchangeRate,
          ...(d.number ? { paymentNumber: d.number } : {}),
          ...(d.memo ? { statement: d.memo } : {}),
          entries,
        };
  }

  /** The engine create/edit pair for one planned transaction. */
  async buildOps(resource: TxnResource, d: TxnDoc, key = ''): Promise<Ops> {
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
        ...(l.taxRateId ? { taxRateId: l.taxRateId } : {}),
        ...tracking(l),
      }));
    const tracking = (l: TxnDoc['lines'][number]) =>
      l.trackingCategories?.length
        ? { trackingCategories: l.trackingCategories }
        : {};
    const discount = () =>
      // Slice 3: always an amount in cents (the engine computes percentages in floating point).
      d.discountCents
        ? { discount: amount(d.discountCents), discountType: 'amount' }
        : {};
    switch (resource) {
      case 'journal-entries':
        return pair(
          ManualJournalsApplication,
          CreateManualJournalDto,
          EditManualJournalDto,
          {
            date: d.date,
            ...(d.number ? { journalNumber: d.number } : {}),
            ...(d.memo ? { description: d.memo } : {}),
            publish: true,
            entries: d.lines.map((l, i) => ({
              index: i + 1,
              accountId: l.accountId,
              debit: amount(l.debitCents),
              credit: amount(l.creditCents),
              ...(l.contactId ? { contactId: l.contactId } : {}),
              ...(l.description ? { note: l.description } : {}),
              ...tracking(l),
            })),
          },
          // A journal without a number gets one on create (taken inside the gate, just before the
          // engine create); an edit sends no number, so the journal keeps the one it has.
          async (a, dto) =>
            a.createManualJournal(
              d.number
                ? dto
                : Object.assign(dto, {
                    journalNumber: await this.newJournalNumber(key),
                  }),
            ),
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
              ...tracking(l),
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
            ...discount(),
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
            ...discount(),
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
            ...discount(),
            ...(d.memo ? { note: d.memo } : {}),
            entries: itemEntries(),
          },
          (a, dto) => a.createCreditNote(dto),
          (a, id, dto) => a.editCreditNote(id, dto),
        );
      case 'payments-received':
        return pair(
          PaymentReceivesApplication,
          CreatePaymentReceivedDto,
          EditPaymentReceivedDto,
          this.paymentBody(resource, d),
          (a, dto) => a.createPaymentReceived(dto),
          (a, id, dto) => a.editPaymentReceive(id, dto),
        );
      case 'bill-payments':
        return pair(
          BillPaymentsApplication,
          CreateBillPaymentDto,
          EditBillPaymentDto,
          this.paymentBody(resource, d),
          (a, dto) => a.createBillPayment(dto),
          (a, id, dto) => a.editBillPayment(id, dto),
        );
      case 'vendor-credits':
        return pair(
          VendorCreditsApplicationService,
          CreateVendorCreditDto,
          EditVendorCreditDto,
          {
            vendorId: d.vendorId,
            vendorCreditDate: d.date,
            vendorCreditNumber: d.number,
            ...(d.referenceNo ? { referenceNo: d.referenceNo } : {}),
            open: true,
            // Slice 4: vendor credits take a transaction discount (an amount), like credit memos.
            ...discount(),
            ...(d.memo ? { note: d.memo } : {}),
            entries: itemEntries(),
          },
          (a, dto) => a.createVendorCredit(dto),
          (a, id, dto) => a.editVendorCredit(id, dto),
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
