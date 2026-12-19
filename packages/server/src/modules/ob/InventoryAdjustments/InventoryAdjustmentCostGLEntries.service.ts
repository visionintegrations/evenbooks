import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { uniq } from 'lodash';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { InventoryCostLotTracker } from '@/modules/InventoryCost/models/InventoryCostLotTracker';
import { InventoryAdjustment } from '@/modules/InventoryAdjutments/models/InventoryAdjustment';
import { Account } from '@/modules/Accounts/models/Account.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { IInventoryCostLotsGLEntriesWriteEvent } from '@/modules/InventoryCost/types/InventoryCost.types';
import { isMissingTable } from '../BooksClosing/ClosingDate.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import {
  ADJUSTMENT_TRANSACTION_TYPE,
  AdjustmentCostHeader,
  buildAdjustmentCostEntries,
} from './InventoryAdjustmentCostGL';

const VOIDS_TABLE = 'obDocumentVoids'; // = VoidDocument.service VOIDS_TABLE

/**
 * Evenbooks M8 P8: writes the cost GL rows of inventory adjustment decreases each time the engine cost job
 * writes its cost-lot GL entries (the same event the invoice/receipt COGS writers use). See
 * InventoryAdjustmentCostGL.ts for the accounting and why reruns never double-post.
 */
@Injectable()
export class InventoryAdjustmentCostGLEntries {
  private readonly logger = new Logger(InventoryAdjustmentCostGLEntries.name);

  constructor(
    private readonly ledgerStorage: LedgerStorageService,
    private readonly tenancyContext: TenancyContext,

    @Inject(InventoryCostLotTracker.name)
    private readonly costLotModel: TenantModelProxy<
      typeof InventoryCostLotTracker
    >,
    @Inject(InventoryAdjustment.name)
    private readonly adjustmentModel: TenantModelProxy<
      typeof InventoryAdjustment
    >,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  @OnEvent(events.inventory.onCostLotsGLEntriesWrite, { suppressErrors: false })
  async onCostLotsGLEntriesWrite({
    startingDate,
    trx,
  }: IInventoryCostLotsGLEntriesWriteEvent) {
    await this.writeAdjustmentCostEntries(startingDate, trx);
  }

  public async writeAdjustmentCostEntries(
    startingDate: Date,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const lots = await this.costLotModel()
      .query(trx)
      .where('direction', 'OUT')
      .where('transaction_type', ADJUSTMENT_TRANSACTION_TYPE)
      .where('cost', '>', 0)
      .modify('filterDateRange', startingDate)
      .orderBy('date', 'ASC')
      .orderBy('id', 'ASC')
      .withGraphFetched('item');

    if (!lots.length) return;

    const adjustmentIds = uniq(lots.map((l) => Number(l.transactionId)));
    const headers = (await this.adjustmentModel()
      .query(trx)
      .whereIn('id', adjustmentIds)) as unknown as AdjustmentCostHeader[];
    const voidedIds = await this.voidedAdjustmentIds(adjustmentIds, trx);

    const accountIds = uniq(
      [
        ...lots.map((l) => l.costAccountId),
        ...headers.map((h) => h.adjustmentAccountId),
        ...lots.map((l) => l.item?.inventoryAccountId),
      ].filter(Boolean),
    );
    const accounts = await this.accountModel()
      .query(trx)
      .whereIn('id', accountIds);
    const meta = await this.tenancyContext.getTenantMetadata();

    const entries = buildAdjustmentCostEntries(lots as any, {
      adjustments: new Map(headers.map((h) => [Number(h.id), h])),
      voidedIds,
      accountNormals: new Map(accounts.map((a) => [a.id, a.accountNormal])),
      baseCurrency: meta?.baseCurrency,
      onSkip: (lot, reason) =>
        this.logger.warn(
          `Inventory adjustment ${lot.transactionId} (item ${lot.itemId}, ${lot.date}): cost ${lot.cost} not posted, ${reason}.`,
        ),
    });
    if (!entries.length) return;

    await this.ledgerStorage.commit(new Ledger(entries), trx);
  }

  private async voidedAdjustmentIds(
    ids: number[],
    trx?: Knex.Transaction,
  ): Promise<Set<number>> {
    try {
      const rows = await (trx ?? this.tenantKnex())(VOIDS_TABLE)
        .where('documentType', ADJUSTMENT_TRANSACTION_TYPE)
        .whereIn('documentId', ids)
        .select('documentId');
      return new Set(rows.map((r) => Number(r.documentId)));
    } catch (e) {
      if (isMissingTable(e)) return new Set();
      throw e;
    }
  }
}
