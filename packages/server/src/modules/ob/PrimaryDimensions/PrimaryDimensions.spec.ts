import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  PRIMARY_BRANCH,
  PRIMARY_WAREHOUSE,
  primaryDimensionsFor,
} from './PrimaryDimensions.testing';
import { PrimaryDimensionsSubscriber } from './PrimaryDimensions.subscriber';
import { OB_RECURRING_PREPARING } from '../RecurringTransactions/RecurringTransactions.types';
import { ValidateBranchExistance } from '@/modules/Branches/integrations/ValidateBranchExistance';
import { InvoiceBranchValidateSubscriber } from '@/modules/Branches/subscribers/Validators/InvoiceBranchValidatorSubscriber';
import { ValidateWarehouseExistance } from '@/modules/Warehouses/Integrations/ValidateWarehouseExistance';
import { BankFeedPostingService } from '../BankFeed/BankFeedPosting.service';
import { SalesTaxService } from '../SalesTax/SalesTax.service';
import { ProgressInvoicingService } from '../Estimates/ProgressInvoicing.service';

/** A thenable query stub: builder calls return itself; `first()` and awaiting resolve the given result. */
const q = (result: unknown) => {
  const b: any = {};
  for (const m of [
    'findById',
    'where',
    'whereIn',
    'orderBy',
    'insertGraphAndFetch',
    'forUpdate',
    'withGraphFetched',
    'patch',
  ])
    b[m] = jest.fn(() => b);
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const dims = primaryDimensionsFor;

describe('PrimaryDimensionsService.fillDocument', () => {
  it('fills the primary branch and warehouse when the features are on and the document has none', async () => {
    const { service, branchQuery } = dims({ branches: true, warehouses: true });
    const dto: any = { customerId: 1 };
    await service.fillDocument(dto, { warehouse: true });
    expect(dto).toEqual({
      customerId: 1,
      branchId: PRIMARY_BRANCH,
      warehouseId: PRIMARY_WAREHOUSE,
    });
    // The marked primary first, else the first branch.
    expect(branchQuery.calls).toContainEqual(['orderBy', ['primary', 'desc']]);
  });

  it('keeps an explicit branch and warehouse', async () => {
    const { service } = dims({ branches: true, warehouses: true });
    const dto: any = { branchId: 11, warehouseId: 12 };
    await service.fillDocument(dto, { warehouse: true });
    expect(dto).toEqual({ branchId: 11, warehouseId: 12 });
  });

  it('changes nothing when the features are off', async () => {
    const { service } = dims();
    const dto: any = { customerId: 1 };
    await service.fillDocument(dto, { warehouse: true });
    expect(dto).toEqual({ customerId: 1 });
  });

  it('fills no warehouse for a branch-only document type', async () => {
    const { service } = dims({ branches: true, warehouses: true });
    const dto: any = {};
    await service.fillDocument(dto);
    expect(dto).toEqual({ branchId: PRIMARY_BRANCH });
  });
});

describe('PrimaryDimensionsService.fillLedgerEntries', () => {
  const entries = () =>
    [
      { transactionType: 'X', transactionId: 1, index: 1, debit: 5 },
      { transactionType: 'X', transactionId: 1, index: 2, credit: 5 },
    ] as any[];

  it('puts a new document on the primary branch', async () => {
    const { service } = dims({ branches: true });
    const out = await service.fillLedgerEntries(entries());
    expect(out.map((e) => e.branchId)).toEqual([
      PRIMARY_BRANCH,
      PRIMARY_BRANCH,
    ]);
  });

  it("mirrors the original rows' branch on a reversal, even none", async () => {
    const onBranch = await dims({
      branches: true,
      existing: { branchId: 9 },
    }).service.fillLedgerEntries(entries());
    expect(onBranch.map((e) => e.branchId)).toEqual([9, 9]);
    const noBranch = await dims({
      branches: true,
      existing: { branchId: null },
    }).service.fillLedgerEntries(entries());
    expect(noBranch.map((e) => e.branchId)).toEqual([undefined, undefined]);
  });

  it('keeps explicit branches and does nothing when the feature is off', async () => {
    const { service } = dims({ branches: true });
    const given = entries().map((e) => ({ ...e, branchId: 4 }));
    expect(await service.fillLedgerEntries(given)).toEqual(given);
    const off = await dims().service.fillLedgerEntries(entries());
    expect(off.every((e) => e.branchId === undefined)).toBe(true);
  });
});

describe('recurring run with branches on', () => {
  /** The engine's own invoice branch validator, listening on the same bus. */
  const bus = (branches: boolean) => {
    const { service } = dims({ branches, warehouses: true });
    const emitter = new EventEmitter2();
    const subscriber = new PrimaryDimensionsSubscriber(service);
    emitter.on(OB_RECURRING_PREPARING, (p) =>
      subscriber.fillRecurringDocument(p),
    );
    const validator = new InvoiceBranchValidateSubscriber(
      new ValidateBranchExistance(
        {
          isMultiBranchesActive: async () => (branches ? 1 : undefined),
        } as any,
        (() => ({
          query: () => ({ findById: async (id: number) => ({ id }) }),
        })) as any,
      ),
    );
    return { emitter, validator };
  };

  it('fills a template invoice that has no branch, so the engine validators accept it', async () => {
    const { emitter, validator } = bus(true);
    const dto: any = { customerId: 1, entries: [{ itemId: 2 }] };
    // Without the default, the engine refuses the template's invoice.
    await expect(
      validator.validateBranchExistanceOnInvoiceCreating({
        saleInvoiceDTO: { ...dto },
      } as any),
    ).rejects.toMatchObject({ errorType: 'BRANCH_ID_REQUIRED' });

    await emitter.emitAsync(OB_RECURRING_PREPARING, {
      txnType: 'invoice',
      template: { id: 1 },
      dto,
    });
    expect(dto.branchId).toBe(PRIMARY_BRANCH);
    expect(dto.warehouseId).toBe(PRIMARY_WAREHOUSE);
    await expect(
      validator.validateBranchExistanceOnInvoiceCreating({
        saleInvoiceDTO: dto,
      } as any),
    ).resolves.toBeUndefined();
    expect(() =>
      new ValidateWarehouseExistance({} as any).validateWarehouseIdExistance(
        dto,
        dto.entries,
      ),
    ).not.toThrow();
  });

  it("keeps the template's explicit branch, and fills no warehouse for an expense", async () => {
    const { emitter } = bus(true);
    const invoice: any = { branchId: 11 };
    const expense: any = {};
    await emitter.emitAsync(OB_RECURRING_PREPARING, {
      txnType: 'invoice',
      template: { id: 1 },
      dto: invoice,
    });
    await emitter.emitAsync(OB_RECURRING_PREPARING, {
      txnType: 'expense',
      template: { id: 2 },
      dto: expense,
    });
    expect(invoice).toEqual({ branchId: 11, warehouseId: PRIMARY_WAREHOUSE });
    expect(expense).toEqual({ branchId: PRIMARY_BRANCH });
  });
});

describe('bank feed Add, reconcile adjustments and void with branches on', () => {
  const build = (service = dims({ branches: true }).service) => {
    const posting = {
      id: 1,
      bankAccountId: 10,
      direction: 'out',
      date: '2026-01-31',
      amount: 100,
      currencyCode: 'USD',
      voidedAt: null,
      lines: [{ index: 1, accountId: 20, amount: 100 }],
    };
    const ledgerStorage = { commit: jest.fn(() => Promise.resolve()) };
    const common = {
      baseCurrency: jest.fn(() => Promise.resolve('USD')),
      trackingFor: jest.fn(() => Promise.resolve([])),
    };
    const s = new BankFeedPostingService(
      {} as any,
      { get: () => 5 } as any,
      {} as any,
      ledgerStorage as any,
      { transactionsLockingGuard: jest.fn() } as any,
      common as any,
      {} as any,
      {} as any,
      (() => ({ query: () => q(posting) })) as any,
      (() => ({})) as any,
      (() => ({
        query: () =>
          q([
            { id: 10, accountNormal: 'debit' },
            { id: 20, accountNormal: 'debit' },
          ]),
      })) as any,
      (() => ({})) as any,
      // Not reconciled.
      (() => ({ query: () => q(null) })) as any,
      {} as any,
      // No in-progress reconcile drafts.
      (() => ({ query: () => q([]) })) as any,
      (() => ({})) as any,
      service,
    );
    return { s, ledgerStorage };
  };
  const branches = (ledgerStorage: { commit: jest.Mock }) => {
    const ledger = (ledgerStorage.commit.mock.calls[0] as any[])[0];
    expect(ledger.entries.length).toBe(2);
    return ledger.entries.map((e: any) => e.branchId);
  };
  const spec = {
    kind: 'expense',
    bankAccountId: 10,
    direction: 'out',
    date: '2026-01-31',
    amountMilli: 100000,
    lines: [{ accountId: 20, amountMilli: 100000 }],
  } as any;

  it('posts the GL rows of an added bank line on the primary branch', async () => {
    const { s, ledgerStorage } = build();
    await s.post(spec, {} as any);
    expect(branches(ledgerStorage)).toEqual([PRIMARY_BRANCH, PRIMARY_BRANCH]);
  });

  it('posts a reconciliation adjustment on the primary branch', async () => {
    const { s, ledgerStorage } = build();
    await s.post(
      { ...spec, kind: 'service_charge', reconciliationId: 4 },
      {} as any,
    );
    expect(branches(ledgerStorage)).toEqual([PRIMARY_BRANCH, PRIMARY_BRANCH]);
  });

  it('leaves the GL rows without a branch when branches are off', async () => {
    const { s, ledgerStorage } = build(dims().service);
    await s.post({ ...spec, reconciliationId: 4 }, {} as any);
    expect(branches(ledgerStorage)).toEqual([undefined, undefined]);
  });

  it("a void reverses on the original rows' branch", async () => {
    const { s, ledgerStorage } = build(
      dims({ branches: true, existing: { branchId: 9 } }).service,
    );
    await s.voidInTransaction(1, 'undo', {} as any);
    expect(branches(ledgerStorage)).toEqual([9, 9]);
  });

  it('a void of rows posted with no branch stays without one', async () => {
    const { s, ledgerStorage } = build(
      dims({ branches: true, existing: { branchId: null } }).service,
    );
    await s.voidInTransaction(1, 'undo', {} as any);
    expect(branches(ledgerStorage)).toEqual([undefined, undefined]);
  });
});

describe('sales tax payment with branches on', () => {
  it('posts the payment GL rows on the primary branch', async () => {
    const ledgerStorage = { commit: jest.fn() };
    const none = (() => ({ query: () => q([]) })) as any;
    const service = new SalesTaxService(
      {} as any,
      { get: () => 5 } as any,
      {} as any,
      ledgerStorage as any,
      {} as any,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      dims({ branches: true }).service,
    );
    await (service as any).postDoc(
      {
        id: 2,
        type: 'payment',
        date: '2026-03-31',
        amount: 40,
        currencyCode: 'USD',
        bankAccountId: 10,
      },
      { liabilityAccountId: 50 },
      false,
      {},
    );
    const ledger = (ledgerStorage.commit.mock.calls[0] as any[])[0];
    expect(ledger.entries.map((e: any) => e.branchId)).toEqual([
      PRIMARY_BRANCH,
      PRIMARY_BRANCH,
    ]);
  });
});

describe('progress invoice with branches on', () => {
  it('fills the primary branch and warehouse when the estimate has none', async () => {
    const createSaleInvoice = {
      createSaleInvoice: jest.fn(async (_dto: any) => ({ id: 30 })),
    };
    const links = {
      getEstimate: jest.fn().mockResolvedValue({
        customerId: 1,
        isConvertedToInvoice: false,
        entries: [
          {
            index: 1,
            itemId: 2,
            quantity: 1,
            rate: 100,
            item: { type: 'service' },
          },
        ],
        discount: 0,
        adjustment: 0,
      }),
      getResponse: jest.fn().mockResolvedValue(null),
      getLinks: jest.fn().mockResolvedValue([]),
      lineProgress: jest
        .fn()
        .mockReturnValue([
          { index: 1, base: 100, invoiced: 0, remaining: 100 },
        ]),
    };
    const service = new ProgressInvoicingService(
      links as any,
      createSaleInvoice as any,
      (() => ({ query: () => q([]) })) as any,
      dims({ branches: true, warehouses: true }).service,
      {
        resolve: async () => '1.000000000',
        baseCurrency: async () => 'USD',
      } as any,
    );
    await service.createProgressInvoice(7, {
      mode: 'percentage',
      percentage: 100,
      invoiceDate: '2026-02-01',
      dueDate: '2026-02-01',
    } as any);
    const dto = createSaleInvoice.createSaleInvoice.mock.calls[0][0];
    expect(dto.branchId).toBe(PRIMARY_BRANCH);
    expect(dto.warehouseId).toBe(PRIMARY_WAREHOUSE);
  });
});
