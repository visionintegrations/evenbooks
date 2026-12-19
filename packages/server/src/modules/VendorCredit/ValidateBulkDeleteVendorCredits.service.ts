import { Injectable, Inject } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';
import { rollbackTrialRun } from '../Tenancy/TenancyDB/TransactionsHooks';
import { DeleteVendorCreditService } from './commands/DeleteVendorCredit.service';
import { rethrowLostTransaction } from '@/modules/ob/LostTransaction/lostTransaction';

@Injectable()
export class ValidateBulkDeleteVendorCreditsService {
  constructor(
    private readonly deleteVendorCreditService: DeleteVendorCreditService,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  public async validateBulkDeleteVendorCredits(
    vendorCreditIds: number[],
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

      for (const vendorCreditId of vendorCreditIds) {
        try {
          await this.deleteVendorCreditService.deleteVendorCredit(
            vendorCreditId,
            trx,
          );
          deletableIds.push(vendorCreditId);
        } catch (error) {
          rethrowLostTransaction(error);
          nonDeletableIds.push(vendorCreditId);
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
