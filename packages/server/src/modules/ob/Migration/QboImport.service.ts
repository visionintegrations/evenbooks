import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { Knex } from 'knex';
import { omit } from 'lodash';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { AccountsApplication } from '@/modules/Accounts/AccountsApplication.service';
import { CreateAccountDTO } from '@/modules/Accounts/CreateAccount.dto';
import { EditAccountDTO } from '@/modules/Accounts/EditAccount.dto';
import { CustomersApplication } from '@/modules/Customers/CustomersApplication.service';
import { CreateCustomerDto } from '@/modules/Customers/dtos/CreateCustomer.dto';
import { EditCustomerDto } from '@/modules/Customers/dtos/EditCustomer.dto';
import { VendorsApplication } from '@/modules/Vendors/VendorsApplication.service';
import { CreateVendorDto } from '@/modules/Vendors/dtos/CreateVendor.dto';
import { EditVendorDto } from '@/modules/Vendors/dtos/EditVendor.dto';
import { ItemsApplicationService } from '@/modules/Items/ItemsApplication.service';
import { CreateItemDto, EditItemDto } from '@/modules/Items/dtos/Item.dto';
import { SaleInvoiceApplication } from '@/modules/SaleInvoices/SaleInvoices.application';
import {
  CreateSaleInvoiceDto,
  EditSaleInvoiceDto,
} from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { BillsApplication } from '@/modules/Bills/Bills.application';
import { CreateBillDto, EditBillDto } from '@/modules/Bills/dtos/Bill.dto';
import { ObEntityType } from '../Search/ObEntityTypes';
import { ExternalIdsService } from '../Integrations/ExternalIds.service';
import { toEditDto as validateDto } from '../Integrations/IntegrationsUpsert.service';
import { runGated } from '../Integrations/UpsertGate';
import { PaymentTermsService } from '../Customers/PaymentTerms.service';
import { CustomerProfilesService } from '../Customers/CustomerProfiles.service';
import { ObCustomersError } from '../Customers/ObCustomers.utils';
import { QboResource } from './qbo/QboColumns';
import { ImportedBillsService } from '../BillApprovals/ImportedBills.service';
import { readQboSheet } from './qbo/QboSheet';
import {
  IndexAccount,
  IndexContact,
  MigrationIndex,
  PlannedRow,
  Ref,
  commitOrder,
  documentNumberKey,
  planQboRows,
} from './qbo/QboPlanner';
import { centsToAmount, parseConversionDate } from './qbo/QboValues';
import { runWithOpeningBalanceLines } from './OpeningBalanceLines.context';
import {
  ParsedAccount,
  ParsedContact,
  ParsedItem,
  ParsedOpenItem,
} from './qbo/QboRows';

export const DEFAULT_MIGRATION_SOURCE = 'qbo-csv';

/**
 * Migration external ids live in their own namespace: `qbo` or `qbo-<anything>`, at most
 * 100 characters (the width of `ob_external_ids.source`).
 */
const MIGRATION_SOURCE = /^qbo(-[a-z0-9._-]{1,96})?$/;

/**
 * The A6 external-id source a migration reads and writes. It is confined to the `qbo`
 * namespace so an import cannot match or update records linked by another integration.
 */
export function migrationSource(value: unknown): string {
  const source =
    value === undefined || value === null || value === ''
      ? DEFAULT_MIGRATION_SOURCE
      : typeof value === 'string'
        ? value.trim().toLowerCase()
        : '';
  if (!MIGRATION_SOURCE.test(source)) {
    throw new ServiceError(
      'IMPORT_SOURCE_INVALID',
      `source must be "qbo" or start with "qbo-", at most 100 characters (default ${DEFAULT_MIGRATION_SOURCE}); other external-id sources belong to integrations.`,
      null,
      HttpStatus.BAD_REQUEST,
    );
  }
  return source;
}

export const RESOURCE_ENTITY: Record<QboResource, ObEntityType> = {
  accounts: 'account',
  customers: 'customer',
  vendors: 'vendor',
  items: 'item',
  invoices: 'invoice',
  bills: 'bill',
};

export interface ImportOptions {
  source?: string;
  conversionDate?: string;
  skipInvalid?: boolean;
  /** Evenbooks G38 slice 2: transaction commits continue from this transaction index. */
  batchStart?: number;
}

const lower = (s: string) => s.trim().toLowerCase();

/** Raw mysql2 errors carry the code; objection wraps them (UniqueViolationError + nativeError). */
const isDuplicateKeyError = (error: any): boolean => {
  const e = error?.nativeError ?? error;
  return (
    e?.code === 'ER_DUP_ENTRY' ||
    e?.errno === 1062 ||
    error?.name === 'UniqueViolationError' ||
    // The loser may instead see the winner's committed row in the service's own name check.
    error?.errorType === ObCustomersError.PAYMENT_TERM_NAME_EXISTS
  );
};

/**
 * Normalises the conversion date to YYYY-MM-DD (it accepts the same formats as the
 * opening-balance endpoint). Open invoices and bills credit/debit Opening Balance Equity,
 * so they need the date: without it nothing stops post-conversion documents.
 */
export function normaliseConversionDate(
  resource: QboResource,
  value: unknown,
): string | undefined {
  const text = typeof value === 'string' ? value.trim() : value;
  if (text === undefined || text === null || text === '') {
    if (resource === 'invoices' || resource === 'bills') {
      throw new ServiceError(
        'CONVERSION_DATE_REQUIRED',
        'conversion_date is required to import open invoices and bills (the last day of the books in QuickBooks).',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    return undefined;
  }
  const date =
    typeof text === 'string' || typeof text === 'number'
      ? parseConversionDate(text)
      : null;
  if (!date) {
    throw new ServiceError(
      'CONVERSION_DATE_INVALID',
      'conversion_date must be a date (YYYY-MM-DD or MM/DD/YYYY).',
      null,
      HttpStatus.BAD_REQUEST,
    );
  }
  return date;
}
const idOf = (record: any): number =>
  typeof record === 'number' ? record : Number(record?.id);

/** Builds "Parent:Child" full names from a parent-id map. */
export function withFullNames<T extends { id: number; name: string }>(
  rows: T[],
  parentOf: (row: T) => number | null | undefined,
): Array<T & { fullName: string }> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fullName = (row: T, depth = 0): string => {
    const parent = parentOf(row) ? byId.get(parentOf(row)) : undefined;
    return parent && depth < 10
      ? `${fullName(parent, depth + 1)}:${row.name}`
      : row.name;
  };
  return rows.map((r) => ({ ...r, fullName: fullName(r) }));
}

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

/**
 * Evenbooks M1: QuickBooks Online CSV/Excel import (dry run and idempotent commit).
 * See docs/evenbooks/design/m1-csv-import.md.
 */
@Injectable()
export class QboImportService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly tenancyContext: TenancyContext,
    private readonly externalIds: ExternalIdsService,
    private readonly accounts: AccountsApplication,
    private readonly customers: CustomersApplication,
    private readonly vendors: VendorsApplication,
    private readonly items: ItemsApplicationService,
    private readonly invoices: SaleInvoiceApplication,
    private readonly bills: BillsApplication,
    private readonly paymentTerms: PaymentTermsService,
    private readonly profiles: CustomerProfilesService,
    @Optional() private readonly cls?: ClsService,
    @Optional() private readonly importedBills?: ImportedBillsService,
  ) {}

  private db() {
    return this.tenantKnex();
  }

  private gate = <T>(work: () => Promise<T>): Promise<T> =>
    runGated(this.cls?.get<string>('organizationId'), work);

  /** Optional Evenbooks tables (A4) may be missing on tenants built before they existed. */
  private async safeRows<T>(query: () => Promise<T[]>): Promise<T[]> {
    try {
      return await query();
    } catch {
      return [];
    }
  }

  async links(entityType: ObEntityType, source: string) {
    const rows = await this.db()('obExternalIds')
      .where({ entityType, source })
      .whereNotNull('entityId')
      .select('externalId', 'entityId');
    return new Map<string, number>(
      rows.map((r: any) => [r.externalId, r.entityId]),
    );
  }

  async loadAccounts(): Promise<IndexAccount[]> {
    const rows = await this.db()('accounts').select(
      'id',
      'name',
      'slug',
      'accountType',
      'parentAccountId',
      'code',
      'predefined',
    );
    return withFullNames(rows as any[], (r) => r.parentAccountId).map((r) => ({
      id: r.id,
      name: r.name,
      fullName: r.fullName,
      accountType: r.accountType,
      slug: r.slug,
      predefined: Boolean(r.predefined),
      code: r.code,
    }));
  }

  async loadContacts(service: 'customer' | 'vendor'): Promise<IndexContact[]> {
    const rows = await this.db()('contacts')
      .where('contactService', service)
      .select('id', 'displayName');
    const parents =
      service === 'customer'
        ? await this.safeRows(() =>
            this.db()('obCustomerProfiles').select(
              'customerId',
              'parentCustomerId',
            ),
          )
        : [];
    const parentOf = new Map(
      parents.map((p: any) => [p.customerId, p.parentCustomerId]),
    );
    return withFullNames(
      rows.map((r: any) => ({ id: r.id, name: r.displayName })),
      (r) => parentOf.get(r.id),
    ).map((r) => ({ id: r.id, displayName: r.name, fullName: r.fullName }));
  }

  /** Loads what the planner needs for one resource. */
  async buildIndex(
    resource: QboResource,
    source: string,
  ): Promise<MigrationIndex> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const needsAccounts = resource === 'accounts' || resource === 'items';
    const contactService =
      resource === 'customers' || resource === 'invoices'
        ? 'customer'
        : resource === 'vendors' || resource === 'bills'
          ? 'vendor'
          : null;
    const index: MigrationIndex = {
      baseCurrency: meta?.baseCurrency || 'USD',
      links: await this.links(RESOURCE_ENTITY[resource], source),
      accounts: needsAccounts ? await this.loadAccounts() : [],
      contacts: contactService ? await this.loadContacts(contactService) : [],
      contactLinks:
        resource === 'invoices' || resource === 'bills'
          ? await this.links(contactService, source)
          : new Map(),
      terms:
        resource === 'customers' || resource === 'invoices'
          ? await this.safeRows(() =>
              this.db()('obPaymentTerms').select('id', 'name'),
            )
          : [],
      items:
        resource === 'items'
          ? await this.db()('items').select('id', 'name')
          : [],
      documentNumbers: new Map(),
    };
    if (resource === 'invoices') {
      const rows = await this.db()('salesInvoices')
        .whereNotNull('invoiceNo')
        .select('id', 'invoiceNo');
      index.documentNumbers = new Map(
        rows.map((r: any) => [documentNumberKey(r.invoiceNo), r.id]),
      );
    }
    if (resource === 'bills') {
      const rows = await this.db()('bills')
        .whereNotNull('billNumber')
        .select('id', 'billNumber', 'vendorId');
      index.documentNumbers = new Map(
        rows.map((r: any) => [
          documentNumberKey(r.billNumber, r.vendorId),
          r.id,
        ]),
      );
    }
    return index;
  }

  /** Parses the file and plans every row against the company's current data. */
  async plan(resource: QboResource, buffer: Buffer, options: ImportOptions) {
    const source = migrationSource(options.source);
    const conversionDate = normaliseConversionDate(
      resource,
      options.conversionDate,
    );
    const sheet = readQboSheet(resource, buffer);
    if (sheet.missing.length) {
      throw new ServiceError(
        'IMPORT_COLUMNS_MISSING',
        `The file has no ${sheet.missing.join(', ')} column. Export the QuickBooks ${resource} list and try again.`,
        { missing: sheet.missing, columns: sheet.columns },
      );
    }
    const index = await this.buildIndex(resource, source);
    const rows = planQboRows(resource, sheet.rows, index, { conversionDate });
    return { source, sheet, rows };
  }

  private summary(resource: QboResource, source: string, rows: PlannedRow[]) {
    const errorRows = rows.filter((r) => r.errors.length).length;
    return {
      resource,
      source,
      totalRows: rows.length,
      validRows: rows.length - errorRows,
      errorRows,
      rows: rows.map((r) => ({
        row: r.row,
        key: r.key,
        action: r.action,
        entityId: r.entityId ?? null,
        errors: r.errors,
        warnings: r.warnings,
        data: r.data,
      })),
    };
  }

  async dryRun(resource: QboResource, buffer: Buffer, options: ImportOptions) {
    const { source, sheet, rows } = await this.plan(resource, buffer, options);
    return { ...this.summary(resource, source, rows), columns: sheet.columns };
  }

  async commit(resource: QboResource, buffer: Buffer, options: ImportOptions) {
    const { source, rows } = await this.plan(resource, buffer, options);
    const invalid = rows.filter((r) => r.errors.length);
    if (invalid.length && !options.skipInvalid) {
      throw new ServiceError(
        'IMPORT_VALIDATION_FAILED',
        `${invalid.length} of ${rows.length} rows have errors. Fix them, or commit with skip_invalid to import the valid rows only.`,
        this.summary(resource, source, rows),
        HttpStatus.BAD_REQUEST,
      );
    }
    const termIds = await this.createMissingTerms(rows);
    const committed = new Map<string, number>();
    const results: any[] = [];
    const counts = { created: 0, updated: 0, matched: 0, failed: 0 };

    for (const r of commitOrder(rows.filter((x) => !x.errors.length))) {
      try {
        const { id, created } = await this.commitRow(
          resource,
          source,
          r,
          committed,
          termIds,
        );
        committed.set(lower(r.key), id);
        const action =
          r.action === 'match' ? 'match' : created ? 'create' : 'update';
        counts[
          action === 'match'
            ? 'matched'
            : action === 'create'
              ? 'created'
              : 'updated'
        ]++;
        results.push({ row: r.row, key: r.key, action, id });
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
    results.sort((a, b) => a.row - b.row);
    return {
      resource,
      source,
      totalRows: rows.length,
      skipped: invalid.length,
      ...counts,
      rows: results,
    };
  }

  private async createMissingTerms(rows: PlannedRow[]) {
    const ids = new Map<string, number>();
    for (const r of rows) {
      if (r.errors.length || !r.createTerm) continue;
      const name = lower(r.createTerm.name);
      if (ids.has(name)) continue;
      ids.set(name, await this.createTerm(r.createTerm));
    }
    return ids;
  }

  /** Creates a term; if a parallel import created the same name first, reuses that one. */
  private async createTerm(term: { name: string; dueDays: number }) {
    try {
      return idOf(
        await this.paymentTerms.createTerm({
          name: term.name,
          type: 'days',
          dueDays: term.dueDays,
        } as any),
      );
    } catch (e) {
      if (!isDuplicateKeyError(e)) throw e;
      const existing = await this.db()('obPaymentTerms')
        .where('name', term.name.trim())
        .first('id');
      if (!existing) throw e;
      return idOf(existing);
    }
  }

  private resolveRef(
    ref: Ref | undefined,
    committed: Map<string, number>,
    termIds?: Map<string, number>,
  ) {
    if (!ref) return undefined;
    if ('id' in ref) return ref.id;
    const id = committed.get(lower(ref.key)) ?? termIds?.get(lower(ref.key));
    if (id === undefined) {
      throw new ServiceError(
        'PARENT_NOT_COMMITTED',
        `"${ref.key}" was not imported, so this row cannot be linked to it.`,
      );
    }
    return id;
  }

  private async commitRow(
    resource: QboResource,
    source: string,
    r: PlannedRow,
    committed: Map<string, number>,
    termIds: Map<string, number>,
  ): Promise<{ id: number; created: boolean }> {
    const entityType = RESOURCE_ENTITY[resource];
    if (r.action === 'match') {
      await this.externalIds.setExternalId({
        entityType,
        entityId: r.entityId,
        source,
        externalId: r.key,
      });
      if (r.linkOnly) return { id: r.entityId, created: false };
    }
    if (resource === 'accounts' && r.linkOnly) {
      return { id: r.entityId, created: false };
    }
    const meta = await this.tenancyContext.getTenantMetadata();
    const ops = await this.buildOps(
      resource,
      r,
      committed,
      termIds,
      meta?.baseCurrency || 'USD',
      { source },
    );
    const upsert = () =>
      this.externalIds.upsert(
        { entityType, source, externalId: r.key },
        ops,
        this.gate,
      );
    // Converted open items credit/debit Opening Balance Equity; only this context may do that.
    const result =
      resource === 'invoices' || resource === 'bills'
        ? await runWithOpeningBalanceLines(upsert)
        : await upsert();
    if (resource === 'customers') {
      await this.applyCustomerProfile(result.id, r, committed, termIds);
    }
    return { id: result.id, created: result.created };
  }

  private async applyCustomerProfile(
    customerId: number,
    r: PlannedRow,
    committed: Map<string, number>,
    termIds: Map<string, number>,
  ) {
    const parentCustomerId = this.resolveRef(r.refs.parent, committed);
    const paymentTermId = this.resolveRef(r.refs.term, committed, termIds);
    if (parentCustomerId === undefined && paymentTermId === undefined) return;
    await this.profiles.editProfile(customerId, {
      ...(parentCustomerId !== undefined ? { parentCustomerId } : {}),
      ...(paymentTermId !== undefined ? { paymentTermId } : {}),
    });
  }

  private async obeAccountId(): Promise<number> {
    const row = await this.db()('accounts')
      .where('slug', 'opening-balance-equity')
      .first('id');
    if (!row) {
      throw new ServiceError(
        'OPENING_BALANCE_EQUITY_NOT_FOUND',
        'The Opening Balance Equity account is missing.',
      );
    }
    return row.id;
  }

  private async buildOps(
    resource: QboResource,
    r: PlannedRow,
    committed: Map<string, number>,
    termIds: Map<string, number>,
    baseCurrency: string,
    ctx: { source: string } = { source: '' },
  ): Promise<{
    create: () => Promise<number>;
    edit: (id: number) => Promise<unknown>;
  }> {
    switch (resource) {
      case 'accounts': {
        const d = r.data as ParsedAccount;
        const body = {
          name: d.name,
          accountType: d.accountType,
          ...(d.code ? { code: d.code } : {}),
          ...(d.description ? { description: d.description } : {}),
          ...(d.detailType ? { detailType: d.detailType } : {}),
          ...(r.refs.parent
            ? { parentAccountId: this.resolveRef(r.refs.parent, committed) }
            : {}),
        };
        return {
          create: async () =>
            idOf(
              await this.accounts.createAccount(
                await validateDto(CreateAccountDTO, body),
              ),
            ),
          edit: async (id) =>
            this.accounts.editAccount(
              id,
              await validateDto(EditAccountDTO, body),
            ),
        };
      }
      case 'customers':
      case 'vendors': {
        const d = r.data as ParsedContact;
        const body: Record<string, unknown> = {
          ...omit(d, ['fullName', 'parentPath', 'terms', 'currency']),
          currencyCode: baseCurrency,
        };
        Object.keys(body).forEach(
          (k) => body[k] === undefined && delete body[k],
        );
        if (resource === 'customers') {
          body.customerType = d.companyName ? 'business' : 'individual';
          return {
            create: async () =>
              idOf(
                await this.customers.createCustomer(
                  await validateDto(CreateCustomerDto, body),
                ),
              ),
            edit: async (id) =>
              this.customers.editCustomer(
                id,
                await validateDto(EditCustomerDto, body),
              ),
          };
        }
        return {
          create: async () =>
            idOf(
              await this.vendors.createVendor(
                await validateDto(CreateVendorDto, body),
              ),
            ),
          edit: async (id) =>
            this.vendors.editVendor(id, await validateDto(EditVendorDto, body)),
        };
      }
      case 'items': {
        const d = r.data as ParsedItem;
        const body: Record<string, unknown> = {
          name: d.name,
          type: d.type,
          code: d.code,
          sellable: d.sellable,
          purchasable: d.purchasable || d.type === 'inventory',
          sellPrice: d.sellPrice,
          costPrice: d.costPrice,
          sellDescription: d.sellDescription,
          purchaseDescription: d.purchaseDescription,
          sellAccountId: this.resolveRef(r.refs.incomeAccount, committed),
          costAccountId: this.resolveRef(r.refs.expenseAccount, committed),
          inventoryAccountId: this.resolveRef(
            r.refs.inventoryAccount,
            committed,
          ),
        };
        Object.keys(body).forEach(
          (k) => body[k] === undefined && delete body[k],
        );
        return {
          create: async () =>
            idOf(
              await this.items.createItem(
                await validateDto(CreateItemDto, body),
              ),
            ),
          edit: async (id) =>
            this.items.editItem(id, await validateDto(EditItemDto, body)),
        };
      }
      case 'invoices':
      case 'bills': {
        const d = r.data as ParsedOpenItem;
        const obeId = await this.obeAccountId();
        const amount = centsToAmount(d.openCents);
        const original =
          d.amountCents !== d.openCents
            ? `, original amount ${centsToAmount(d.amountCents).toFixed(2)}`
            : '';
        const description = `Open balance from QuickBooks ${resource === 'invoices' ? 'invoice' : 'bill'} ${d.number}${original}`;
        const contactId = this.resolveRef(r.refs.contact, committed);
        if (resource === 'invoices') {
          const term = this.resolveRef(r.refs.term, committed);
          const body = {
            customerId: contactId,
            invoiceDate: d.date,
            dueDate: d.dueDate,
            invoiceNo: d.number,
            delivered: true,
            ...(d.memo ? { invoiceMessage: d.memo } : {}),
            ...(term !== undefined ? { paymentTermId: term } : {}),
            entries: [
              {
                index: 1,
                description,
                quantity: 1,
                rate: amount,
                sellAccountId: obeId,
              },
            ],
          };
          return {
            create: async () =>
              idOf(
                await this.invoices.createSaleInvoice(
                  await validateDto(CreateSaleInvoiceDto, body),
                ),
              ),
            edit: async (id) =>
              this.invoices.editSaleInvoice(
                id,
                await validateDto(EditSaleInvoiceDto, body),
              ),
          };
        }
        const body = {
          vendorId: contactId,
          billDate: d.date,
          dueDate: d.dueDate,
          billNumber: d.number,
          referenceNo: d.number,
          open: true,
          ...(d.memo ? { note: d.memo } : {}),
          entries: [
            {
              index: 1,
              description,
              quantity: 1,
              rate: amount,
              costAccountId: obeId,
            },
          ],
        };
        // Evenbooks M7.4b: bill approval applies to imported bills (see ImportedBillsService).
        const importedBills = this.importedBills;
        return {
          create: async () => {
            const dto = await validateDto(CreateBillDto, body);
            return idOf(
              importedBills
                ? await importedBills.create(dto, { source: ctx.source })
                : await this.bills.createBill(dto),
            );
          },
          edit: async (id) => {
            const dto = await validateDto(EditBillDto, body);
            return importedBills
              ? importedBills.edit(id, dto)
              : this.bills.editBill(id, dto);
          },
        };
      }
    }
  }
}
