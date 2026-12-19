import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';
import { rollbackTrialRun } from '../Tenancy/TenancyDB/TransactionsHooks';
import { DeleteSaleReceipt } from './commands/DeleteSaleReceipt.service';
import { rethrowLostTransaction } from '@/modules/ob/LostTransaction/lostTransaction';

@Injectable()
export class ValidateBulkDeleteSaleReceiptsService {
  constructor(
    private readonly deleteSaleReceiptService: DeleteSaleReceipt,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  public async validateBulkDeleteSaleReceipts(
    saleReceiptIds: number[],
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

      for (const saleReceiptId of saleReceiptIds) {
        try {
          await this.deleteSaleReceiptService.deleteSaleReceipt(
            saleReceiptId,
            trx,
          );
          deletableIds.push(saleReceiptId);
        } catch (error) {
          rethrowLostTransaction(error);
          nonDeletableIds.push(saleReceiptId);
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
