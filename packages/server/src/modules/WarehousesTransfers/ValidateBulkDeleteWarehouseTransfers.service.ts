import { Injectable, Inject } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';
import { rollbackTrialRun } from '../Tenancy/TenancyDB/TransactionsHooks';
import { DeleteWarehouseTransfer } from './commands/DeleteWarehouseTransfer';
import { rethrowLostTransaction } from '@/modules/ob/LostTransaction/lostTransaction';

@Injectable()
export class ValidateBulkDeleteWarehouseTransfersService {
  constructor(
    private readonly deleteWarehouseTransferService: DeleteWarehouseTransfer,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  public async validateBulkDeleteWarehouseTransfers(
    warehouseTransferIds: number[],
  ): Promise<{
    deletableCount: number;
    nonDeletableCount: number;
    deletableIds: number[];
    nonDeletableIds: number[];
  }> {
    const trx = await this.tenantKnex().transaction({
      isolationLevel: 'read uncommitted',
    });

    try {
      const deletableIds: number[] = [];
      const nonDeletableIds: number[] = [];

      for (const warehouseTransferId of warehouseTransferIds) {
        try {
          await this.deleteWarehouseTransferService.deleteWarehouseTransfer(
            warehouseTransferId,
            trx,
          );
          deletableIds.push(warehouseTransferId);
        } catch (error) {
          rethrowLostTransaction(error);
          nonDeletableIds.push(warehouseTransferId);
        }
      }

      await rollbackTrialRun(trx);

      return {
        deletableCount: deletableIds.length,
        nonDeletableCount: nonDeletableIds.length,
        deletableIds,
        nonDeletableIds,
      };
    } catch (error) {
      await rollbackTrialRun(trx);
      throw error;
    }
  }
}
