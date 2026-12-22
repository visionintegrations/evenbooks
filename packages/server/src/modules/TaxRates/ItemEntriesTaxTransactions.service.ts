import { Inject, Injectable } from '@nestjs/common';
import { keyBy, sumBy } from 'lodash';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { TaxRateModel } from './models/TaxRate.model';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { FeaturesManager } from '../Features/FeaturesManager';
import { Features } from '@/common/types/Features';

@Injectable()
export class ItemEntriesTaxTransactions {
  constructor(
    @Inject(ItemEntry.name)
    private itemEntryModel: TenantModelProxy<typeof ItemEntry>,

    @Inject(TaxRateModel.name)
    private taxRateModel: TenantModelProxy<typeof TaxRateModel>,

    private readonly featuresManager: FeaturesManager,
  ) {}

  /**
   * Associates tax amount withheld to the model.
   *
   * Evenbooks: always set, so an edit that removes the tax stores 0. A line without a tax
   * rate counts as untaxed, except a saved line sent back without its rate: the storage keeps
   * the saved rate then, and the ledger posts it.
   * @param model
   * @param oldEntries - The saved entries of the edited document.
   * @returns
   */
  public assocTaxAmountWithheldFromEntries = (
    model: any,
    oldEntries: Pick<ItemEntry, 'id' | 'taxRate'>[] = [],
  ) => {
    const oldEntriesById = keyBy(oldEntries, 'id');
    const entries = model.entries.map((entry) => {
      const taxRate =
        entry.taxRate === undefined
          ? oldEntriesById[entry.id]?.taxRate
          : entry.taxRate;

      return this.itemEntryModel().fromJson({
        ...entry,
        taxRate: taxRate ?? 0,
      });
    });
    model.taxAmountWithheld = sumBy(entries, 'taxAmount') || 0;

    return model;
  };

  /**
   * Associates tax rate id from tax code to entries.
   * @param {any} entries
   */
  public assocTaxRateIdFromCodeToEntries = async (entries: any) => {
    const isSalesTaxEnabled = await this.featuresManager.accessible(
      Features.SALES_TAX,
    );
    if (!isSalesTaxEnabled) return entries;

    const entriesWithCode = entries.filter((entry) => entry.taxCode);
    const taxCodes = entriesWithCode.map((entry) => entry.taxCode);
    const foundTaxCodes = await this.taxRateModel()
      .query()
      .whereIn('code', taxCodes);

    const taxCodesMap = keyBy(foundTaxCodes, 'code');

    return entries.map((entry) => {
      if (entry.taxCode) {
        entry.taxRateId = taxCodesMap[entry.taxCode]?.id;
      }
      return entry;
    });
  };

  /**
   * Associates tax rate from tax id to entries.
   * @returns {Promise<ItemEntry[]>}
   */
  public assocTaxRateFromTaxIdToEntries = async (entries: ItemEntry[]) => {
    // Evenbooks: a line whose tax rate is cleared loses the saved percentage too.
    entries.forEach((entry) => {
      if (entry.taxRateId === null) entry.taxRate = null;
    });
    const isSalesTaxEnabled = await this.featuresManager.accessible(
      Features.SALES_TAX,
    );
    if (!isSalesTaxEnabled) return entries;

    const entriesWithId = entries.filter((e) => e.taxRateId);
    const taxRateIds = entriesWithId.map((e) => e.taxRateId);
    const foundTaxes = await this.taxRateModel()
      .query()
      .whereIn('id', taxRateIds);

    const taxRatesMap = keyBy(foundTaxes, 'id');

    return entries.map((entry) => {
      if (entry.taxRateId) {
        entry.taxRate = taxRatesMap[entry.taxRateId]?.rate;
      }
      return entry;
    });
  };
}
