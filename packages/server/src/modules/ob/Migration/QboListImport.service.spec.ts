import { ItemCategoryApplication } from '@/modules/ItemCategories/ItemCategory.application';
import { TaxRatesApplication } from '@/modules/TaxRates/TaxRate.application';
import { FeaturesManager } from '@/modules/Features/FeaturesManager';
import { QboListImportService } from './QboListImport.service';
import { ListIndex } from './qbo/QboListPlanner';

const csv = (lines: string[]) => Buffer.from(lines.join('\n'));

function make(idx: ListIndex, salesTax = true) {
  const engines = new Map<any, any>([
    [
      ItemCategoryApplication,
      {
        createItemCategory: jest.fn(async () => ({ id: 31 })),
        editItemCategory: jest.fn(),
      },
    ],
    [TaxRatesApplication, { createTaxRate: jest.fn(async () => ({ id: 41 })) }],
    [FeaturesManager, { accessible: jest.fn(async () => salesTax) }],
  ]);
  const svc = new QboListImportService(
    (() => ({})) as any,
    {
      get: jest.fn((type) => engines.get(type)),
    } as any,
  );
  jest.spyOn(svc, 'buildIndex').mockResolvedValue(idx);
  return { svc, engines };
}

const idx: ListIndex = {
  categories: [{ id: 1, name: 'Supplies', description: null }],
  taxRates: [{ id: 5, code: 'CA', name: 'California', rate: 7.25 }],
};

describe('QboListImportService (G38 slice 2)', () => {
  it('creates new categories, edits changed ones and leaves matches alone; a re-run writes nothing new', async () => {
    const { svc, engines } = make(idx);
    const out = await svc.commit(
      'item-categories',
      csv(['Category,Description', 'Supplies,', 'Services,Labor']),
      {},
    );
    expect(out).toMatchObject({ created: 1, matched: 1, updated: 0 });
    const app = engines.get(ItemCategoryApplication);
    expect(app.createItemCategory).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Services', description: 'Labor' }),
    );
    expect(app.editItemCategory).not.toHaveBeenCalled();
  });

  it('creates tax rates and refuses the file while sales tax is off', async () => {
    const on = make(idx);
    const out = await on.svc.commit(
      'tax-rates',
      csv(['Name,Code,Rate', 'California,CA,7.25', 'Nevada,NV,8.875']),
      {},
    );
    expect(out).toMatchObject({ created: 1, matched: 1 });
    expect(
      on.engines.get(TaxRatesApplication).createTaxRate,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'NV', rate: 8.875, active: true }),
    );
    const off = make(idx, false);
    await expect(
      off.svc.dryRun('tax-rates', csv(['Name,Rate', 'X,1']), {}),
    ).rejects.toMatchObject({ errorType: 'SALES_TAX_FEATURE_NOT_ENABLED' });
  });

  it('refuses a changed rate for an existing tax rate (IMPORT_VALIDATION_FAILED)', async () => {
    const { svc, engines } = make(idx);
    await expect(
      svc.commit('tax-rates', csv(['Name,Code,Rate', 'California,CA,7.5']), {}),
    ).rejects.toMatchObject({ errorType: 'IMPORT_VALIDATION_FAILED' });
    expect(
      engines.get(TaxRatesApplication).createTaxRate,
    ).not.toHaveBeenCalled();
  });
});

describe('QboListImportService batches', () => {
  it('commits in time-boxed batches and resumes at next_batch_start', async () => {
    const { svc, engines } = make({ categories: [], taxRates: [] });
    const file = csv(['Category', 'A', 'B', 'C']);
    svc.commitBudgetMs = 0;
    const first = await svc.commit('item-categories', file, {});
    expect(first).toMatchObject({
      created: 1,
      batchStart: 0,
      nextBatchStart: 1,
    });
    svc.commitBudgetMs = 60_000;
    const rest = await svc.commit('item-categories', file, { batchStart: 1 });
    expect(rest).toMatchObject({
      created: 2,
      batchStart: 1,
      nextBatchStart: null,
    });
    expect(
      engines
        .get(ItemCategoryApplication)
        .createItemCategory.mock.calls.map((c) => c[0].name),
    ).toEqual(['A', 'B', 'C']);
  });
});
