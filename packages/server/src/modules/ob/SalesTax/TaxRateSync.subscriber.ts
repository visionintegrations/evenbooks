import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  ITaxRateDeletingPayload,
  ITaxRateEditedPayload,
} from '@/modules/TaxRates/TaxRates.types';
import {
  ObTaxRateAgency,
  ObTaxRateComponent,
} from './models/ObSalesTax.models';
import { SalesTaxError, taxError, toMilli } from './SalesTax.utils';

/**
 * Evenbooks C2: keeps agency mappings and combined-rate components in step with the
 * engine's tax rates. The engine "edits" a rate whose name/code/rate changed by deleting the
 * row and inserting a new one, so mappings are copied to the new id (the old id keeps its
 * mapping for the GL rows that still reference it).
 */
@Injectable()
export class TaxRateSyncSubscriber {
  constructor(
    @Inject(ObTaxRateAgency.name)
    private readonly rateAgencyModel: TenantModelProxy<typeof ObTaxRateAgency>,
    @Inject(ObTaxRateComponent.name)
    private readonly componentModel: TenantModelProxy<
      typeof ObTaxRateComponent
    >,
  ) {}

  @OnEvent(events.taxRates.onEdited, { suppressErrors: false })
  async onEdited({ oldTaxRate, taxRate, trx }: ITaxRateEditedPayload) {
    if (!oldTaxRate || !taxRate) return;
    const oldId = oldTaxRate.id;
    const newId = taxRate.id;
    const rateChanged = toMilli(oldTaxRate.rate) !== toMilli(taxRate.rate);

    const asComponent = await this.componentModel()
      .query(trx)
      .where('component_tax_rate_id', oldId);
    const asCombined = await this.componentModel()
      .query(trx)
      .where('combined_tax_rate_id', oldId);
    if (rateChanged && (asComponent.length || asCombined.length)) {
      // A combined rate is always the sum of its components.
      throw taxError(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
    }
    if (oldId === newId) return;

    const mapping = await this.rateAgencyModel()
      .query(trx)
      .findOne({ tax_rate_id: oldId });
    if (mapping) {
      await this.rateAgencyModel()
        .query(trx)
        .insert({ taxRateId: newId, agencyId: mapping.agencyId } as any);
    }
    // Combined rates now use the renamed component (same agency, same rate).
    if (asComponent.length) {
      await this.componentModel()
        .query(trx)
        .where('component_tax_rate_id', oldId)
        .patch({ componentTaxRateId: newId } as any);
    }
    // A renamed combined rate keeps its components; the old id keeps them for history.
    for (const c of asCombined) {
      await this.componentModel()
        .query(trx)
        .insert({
          combinedTaxRateId: newId,
          componentTaxRateId: c.componentTaxRateId,
          rate: c.rate,
          index: c.index,
        } as any);
    }
  }

  @OnEvent(events.taxRates.onDeleting, { suppressErrors: false })
  async onDeleting({ oldTaxRate, trx }: ITaxRateDeletingPayload) {
    if (!oldTaxRate) return;
    const asComponent = await this.componentModel()
      .query(trx)
      .where('component_tax_rate_id', oldTaxRate.id)
      .first();
    if (asComponent) throw taxError(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
  }
}
