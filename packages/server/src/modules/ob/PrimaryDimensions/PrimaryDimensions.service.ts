import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Branch } from '@/modules/Branches/models/Branch.model';
import { Warehouse } from '@/modules/Warehouses/models/Warehouse.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { BranchesSettingsService } from '@/modules/Branches/BranchesSettings';
import { WarehousesSettings } from '@/modules/Warehouses/WarehousesSettings';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';

export interface FillDocumentOptions {
  /** The document type is checked by the engine's warehouse validators (sales and purchase documents). */
  warehouse?: boolean;
  trx?: Knex.Transaction;
}

/**
 * Evenbooks: when a company has the classic branches and/or warehouses feature on, the engine requires
 * `branchId` / `warehouseId` on documents. Documents the engine builds on its own (recurring runs, progress
 * invoices) and GL rows Evenbooks writes directly (bank feed, reconcile adjustments, sales tax) get the
 * primary branch / warehouse here when they have none. An explicit value is never replaced, and nothing
 * changes when the feature is off. See docs/evenbooks/design/p10a-api-keys-compat.md.
 */
@Injectable()
export class PrimaryDimensionsService {
  constructor(
    private readonly branchesSettings: BranchesSettingsService,
    private readonly warehousesSettings: WarehousesSettings,
    @Inject(Branch.name)
    private readonly branchModel: TenantModelProxy<typeof Branch>,
    @Inject(Warehouse.name)
    private readonly warehouseModel: TenantModelProxy<typeof Warehouse>,
    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,
  ) {}

  /** The primary branch id (the first branch when none is marked primary); null when the feature is off. */
  public async primaryBranchId(trx?: Knex.Transaction): Promise<number | null> {
    if (!(await this.branchesSettings.isMultiBranchesActive())) return null;
    const branch = await this.branchModel()
      .query(trx)
      .orderBy('primary', 'desc')
      .orderBy('id', 'asc')
      .first();
    return branch?.id ?? null;
  }

  /** The primary warehouse id (the first when none is marked primary); null when the feature is off. */
  public async primaryWarehouseId(
    trx?: Knex.Transaction,
  ): Promise<number | null> {
    if (!(await this.warehousesSettings.isMultiWarehousesActive())) return null;
    const warehouse = await this.warehouseModel()
      .query(trx)
      .orderBy('primary', 'desc')
      .orderBy('id', 'asc')
      .first();
    return warehouse?.id ?? null;
  }

  /**
   * Fills a missing document-level `branchId` (and `warehouseId` when `warehouse` is set) in place. The
   * engine's warehouse validator accepts entries without a warehouse once the document has one, so lines
   * are left as they are.
   */
  public async fillDocument<
    T extends { branchId?: number | null; warehouseId?: number | null },
  >(dto: T, options: FillDocumentOptions = {}): Promise<T> {
    if (!dto) return dto;
    if (!dto.branchId) {
      const branchId = await this.primaryBranchId(options.trx);
      if (branchId) dto.branchId = branchId;
    }
    if (options.warehouse && !dto.warehouseId) {
      const warehouseId = await this.primaryWarehouseId(options.trx);
      if (warehouseId) dto.warehouseId = warehouseId;
    }
    return dto;
  }

  /**
   * Fills a missing `branchId` on GL entries written directly to the ledger. When the document already
   * has GL rows (a void or a re-post after an edit), its entries take those rows' branch, even none, so a
   * reversal always lands on the branch of what it reverses. A new document takes the primary branch.
   */
  public async fillLedgerEntries(
    entries: ILedgerEntry[],
    trx?: Knex.Transaction,
  ): Promise<ILedgerEntry[]> {
    if (!entries.some((e) => !e.branchId)) return entries;
    const primary = await this.primaryBranchId(trx);
    if (!primary) return entries;

    const byDoc = new Map<string, number | null>();
    for (const e of entries) {
      if (e.branchId) continue;
      const key = `${e.transactionType}:${e.transactionId}`;
      if (!byDoc.has(key)) {
        const existing = await this.ledgerModel()
          .query(trx)
          .where('referenceType', e.transactionType)
          .where('referenceId', e.transactionId)
          .first();
        byDoc.set(key, existing ? (existing.branchId ?? null) : primary);
      }
    }
    return entries.map((e) => {
      if (e.branchId) return e;
      const branchId = byDoc.get(`${e.transactionType}:${e.transactionId}`);
      return branchId ? { ...e, branchId } : e;
    });
  }
}
