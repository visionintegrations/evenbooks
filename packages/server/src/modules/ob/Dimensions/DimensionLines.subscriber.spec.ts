import { ServiceError } from '@/modules/Items/ServiceError';
import { TrackingCategoryModule } from '@/modules/TrackingCategories/types/TrackingCategory.types';
import {
  DimensionLinesSubscriber,
  extractPayloadLines,
} from './DimensionLines.subscriber';

const CLASS = 1;
const LOCATION = 2;
const settings = (overrides: Record<string, any> = {}) => ({
  trackClasses: true,
  trackLocations: true,
  classAssignment: 'per_line',
  locationLabel: 'Location',
  classCategoryId: CLASS,
  locationCategoryId: LOCATION,
  trackingCategoriesEnabled: true,
  ...overrides,
});

const make = (s = settings()) => {
  const validator = { validateEntries: jest.fn().mockResolvedValue(undefined) };
  const settingsService = { getSettings: jest.fn().mockResolvedValue(s) };
  return {
    validator,
    subscriber: new DimensionLinesSubscriber(
      validator as any,
      settingsService as any,
    ),
  };
};
const line = (index: number, ...tags: Array<[number, number]>) => ({
  index,
  trackingCategories: tags.map(([categoryId, optionId]) => ({
    categoryId,
    optionId,
  })),
});

describe('extractPayloadLines', () => {
  it('reads entries or categories from the *DTO and old* keys', () => {
    expect(
      extractPayloadLines({
        trx: {},
        oldSaleInvoice: { entries: [line(1, [CLASS, 3])] },
        saleInvoiceDTO: { entries: [line(1, [CLASS, 4])] },
      }),
    ).toEqual({
      lines: [line(1, [CLASS, 4])],
      oldLines: [line(1, [CLASS, 3])],
    });
    expect(
      extractPayloadLines({ expenseDTO: { categories: [line(1)] } }).lines,
    ).toHaveLength(1);
    expect(extractPayloadLines({ trx: {} })).toEqual({
      lines: [],
      oldLines: [],
    });
  });
});

describe('DimensionLinesSubscriber', () => {
  it('does nothing for untagged documents', async () => {
    const { subscriber, validator } = make(
      settings({ trackingCategoriesEnabled: false }),
    );
    await subscriber.onInvoice({ saleInvoiceDTO: { entries: [{ index: 1 }] } });
    expect(validator.validateEntries).not.toHaveBeenCalled();
  });

  it('rejects tags while tracking is off', async () => {
    const { subscriber } = make(settings({ trackingCategoriesEnabled: false }));
    await expect(
      subscriber.onBill({ billDTO: { entries: [line(1, [CLASS, 3])] } }),
    ).rejects.toMatchObject({
      errorType: 'TRACKING_CATEGORIES_FEATURE_NOT_ENABLED',
    });
  });

  it('runs the engine validator with the module and previous assignments', async () => {
    const { subscriber, validator } = make();
    await subscriber.onExpense({
      oldExpense: { categories: [line(1, [CLASS, 9])] },
      expenseDTO: { categories: [line(1, [CLASS, 3], [LOCATION, 7])] },
    });
    expect(validator.validateEntries).toHaveBeenCalledWith(
      [expect.objectContaining({ index: 1 })],
      expect.objectContaining({
        module: TrackingCategoryModule.Expenses,
        allowInactive: true,
        previousAssignments: ['1:9'],
        previousCategoryIds: [CLASS],
      }),
    );
  });

  it('enforces one location per transaction', async () => {
    const { subscriber } = make();
    const error = await subscriber
      .onInvoice({
        saleInvoiceDTO: {
          entries: [line(1, [LOCATION, 7]), line(2, [LOCATION, 8])],
        },
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error.errorType).toBe('LOCATION_PER_TRANSACTION');
  });

  it('allows different classes per line unless classes are per transaction', async () => {
    const lines = [line(1, [CLASS, 3]), line(2, [CLASS, 4])];
    await expect(
      make().subscriber.onReceipt({ saleReceiptDTO: { entries: lines } }),
    ).resolves.toBeUndefined();
    await expect(
      make(
        settings({ classAssignment: 'per_transaction' }),
      ).subscriber.onReceipt({
        saleReceiptDTO: { entries: lines },
      }),
    ).rejects.toMatchObject({ errorType: 'CLASS_PER_TRANSACTION' });
  });

  it('propagates engine validation errors', async () => {
    const { subscriber, validator } = make();
    validator.validateEntries.mockRejectedValue(
      new ServiceError('TRACKING_CATEGORY_OPTION_MISMATCH'),
    );
    await expect(
      subscriber.onCreditNote({
        creditNoteDTO: { entries: [line(1, [CLASS, 99])] },
      }),
    ).rejects.toMatchObject({ errorType: 'TRACKING_CATEGORY_OPTION_MISMATCH' });
  });
});
