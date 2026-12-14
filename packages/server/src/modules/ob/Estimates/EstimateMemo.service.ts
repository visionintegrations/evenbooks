import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleEstimate } from '@/modules/SaleEstimates/models/SaleEstimate';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ObEstimateMemo } from './models/ObEstimateMemo.model';

const ESTIMATE_NOT_FOUND = 'SALE_ESTIMATE_NOT_FOUND';

/**
 * Evenbooks M3: the internal estimate memo. It lives in its own table so the engine's
 * customer-facing fields (note, terms and conditions) never carry it to the PDF or public page.
 */
@Injectable()
export class EstimateMemoService {
  constructor(
    @Inject(SaleEstimate.name)
    private readonly saleEstimateModel: TenantModelProxy<typeof SaleEstimate>,

    @Inject(ObEstimateMemo.name)
    private readonly memoModel: TenantModelProxy<typeof ObEstimateMemo>,
  ) {}

  private async assertEstimate(estimateId: number) {
    const estimate = await this.saleEstimateModel()
      .query()
      .findById(estimateId);
    if (!estimate) {
      throw new ServiceError(
        ESTIMATE_NOT_FOUND,
        'Estimate not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
  }

  async getMemo(estimateId: number) {
    await this.assertEstimate(estimateId);
    const row = await this.memoModel().query().findOne({ estimateId });
    return { estimateId, memo: row?.memo ?? '' };
  }

  async setMemo(estimateId: number, memo: string | null | undefined) {
    await this.assertEstimate(estimateId);
    const value = (memo ?? '').trim();
    const existing = await this.memoModel().query().findOne({ estimateId });
    if (!value) {
      if (existing)
        await this.memoModel().query().findById(existing.id).delete();
    } else if (existing) {
      await this.memoModel()
        .query()
        .findById(existing.id)
        .patch({ memo: value });
    } else {
      await this.memoModel().query().insert({ estimateId, memo: value });
    }
    return { estimateId, memo: value };
  }

  async deleteMemo(estimateId: number, trx?: Knex.Transaction) {
    await this.memoModel().query(trx).where({ estimateId }).delete();
  }
}
