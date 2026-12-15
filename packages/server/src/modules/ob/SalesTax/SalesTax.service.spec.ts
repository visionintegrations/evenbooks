import { SalesTaxService } from './SalesTax.service';
import { PrimaryDimensionsService } from '../PrimaryDimensions/PrimaryDimensions.service';
import {
  PRIMARY_BRANCH,
  primaryDimensionsFor,
} from '../PrimaryDimensions/PrimaryDimensions.testing';
import { ForbiddenException } from '@nestjs/common';
import { ObSalesTaxController, voidAbilityFor } from './SalesTax.controller';
import { SalesTaxError } from './SalesTax.utils';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { IDEMPOTENT_ROUTE } from '@/modules/Idempotency/Idempotency.decorator';
import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';

type Call = [string, any[]];

/**
 * A fake model proxy: every query records its chained calls and resolves to
 * `resolve(calls)`. Lets the tests assert row locks, modifiers and writes.
 */
const fakeModel = (resolve: (calls: Call[]) => any) => {
  const queries: Call[][] = [];
  const proxy: any = () => ({
    query: (trx?: unknown) => {
      const calls: Call[] = [['query', [trx]]];
      queries.push(calls);
      const builder: any = new Proxy(
        {},
        {
          get: (_t, prop: string) => {
            if (prop === 'then') {
              return (res: any, rej: any) =>
                Promise.resolve()
                  .then(() => resolve(calls))
                  .then(res, rej);
            }
            return (...args: any[]) => {
              calls.push([prop, args]);
              // Run nested builder callbacks (where(fn), onBuild(fn)) on this builder.
              if (typeof args[0] === 'function') args[0](builder);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  });
  proxy.queries = queries;
  return proxy;
};
const has = (calls: Call[], method: string) =>
  calls.some(([m]) => m === method);
const modifiedActive = (calls: Call[]) =>
  calls.some(([m, a]) => m === 'modify' && a[0] === 'active');

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const AGENCY = {
  id: 1,
  name: 'State Dept (example)',
  filingFrequency: 'quarterly',
  startDate: '2026-01-01',
  reportingMethod: 'accrual',
  active: true,
  liabilityAccountId: 50,
};

const setup = (
  opts: {
    filed?: boolean;
    doc?: any;
    account?: any;
    dims?: PrimaryDimensionsService;
  } = {},
) => {
  const outerTrxSeen: unknown[] = [];
  const uow: any = {
    withTransaction: async (work: any, trx?: unknown) => {
      outerTrxSeen.push(trx);
      return work(trx || { id: 'inner' });
    },
  };
  const agencyModel = fakeModel((calls) => {
    // The name-uniqueness lookup finds no other agency.
    if (calls.some(([m, a]) => m === 'where' && a[0] === 'name'))
      return undefined;
    return has(calls, 'findById') || has(calls, 'first') ? AGENCY : [AGENCY];
  });
  const filingModel = fakeModel((calls) => {
    if (has(calls, 'patch')) return opts.filed ? 1 : 0;
    if (has(calls, 'findOne') || has(calls, 'first'))
      return opts.filed ? { id: 9 } : undefined;
    return [];
  });
  const empty = () => fakeModel(() => []);
  const paymentModel = fakeModel((calls) =>
    has(calls, 'findById') || (opts.doc && has(calls, 'insertAndFetch'))
      ? opts.doc
      : has(calls, 'first')
        ? undefined
        : [],
  );
  // The adjustment/offset account: one row by id, a list for the GL normals.
  const accountModel = opts.account
    ? fakeModel((calls) =>
        has(calls, 'findById') ? opts.account : [opts.account],
      )
    : empty();
  const ledgerStorage = { commit: jest.fn() };
  const transactionModel = fakeModel((calls) =>
    has(calls, 'first') ? { credit: 0, debit: 0 } : [],
  );
  const service = new SalesTaxService(
    uow,
    { get: () => 5 } as any,
    { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    ledgerStorage as any,
    { transactionsLockingGuard: jest.fn() } as any,
    agencyModel,
    empty(),
    empty(),
    filingModel,
    paymentModel,
    empty(),
    accountModel,
    transactionModel,
    opts.dims ?? primaryDimensionsFor().service,
  );
  return {
    service,
    ledgerStorage,
    agencyModel,
    filingModel,
    paymentModel,
    transactionModel,
    outerTrxSeen,
  };
};

describe('C2 SalesTaxService: filing integrity', () => {
  it('rejects changing the reporting method once a period is filed', async () => {
    const { service, filingModel, agencyModel } = setup({ filed: true });
    const code = await codeOf(
      service.editAgency(1, {
        name: AGENCY.name,
        filingFrequency: 'quarterly',
        startDate: '2026-01-01',
        reportingMethod: 'cash',
      } as any),
    );
    expect(code).toBe(SalesTaxError.TAX_AGENCY_METHOD_LOCKED);
    expect(filingModel.queries.some(modifiedActive)).toBe(true);
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
  });

  it('allows changing the reporting method while nothing is filed', async () => {
    const { service } = setup({ filed: false });
    const code = await codeOf(
      service.editAgency(1, {
        name: AGENCY.name,
        filingFrequency: 'quarterly',
        startDate: '2026-01-01',
        reportingMethod: 'cash',
      } as any),
    );
    expect(code).toBeNull();
  });

  it('takes a row lock on the agency when filing', async () => {
    const { service, agencyModel } = setup({ filed: true });
    const code = await codeOf(service.fileReturn(1, '2026-01-01'));
    expect(code).toBe(SalesTaxError.TAX_PERIOD_FILED);
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
  });

  it('unfiling marks the filing unfiled (keeps the snapshot), under the agency lock', async () => {
    const { service, agencyModel, filingModel } = setup({ filed: true });
    const res: any = await service.unfileReturn(1, '2026-01-01');
    expect(res.status).toBe('open');
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
    const write = filingModel.queries.find((c) => has(c, 'patch'))!;
    expect(write).toBeDefined();
    expect(modifiedActive(write)).toBe(true);
    const patch = write.find(([m]) => m === 'patch')![1][0];
    expect(patch.unfiledAt).toBeTruthy();
    expect(patch.unfiledBy).toBe(5);
    expect(filingModel.queries.some((c) => has(c, 'delete'))).toBe(false);
  });

  it('unfiling an open period is rejected', async () => {
    const { service } = setup({ filed: false });
    expect(await codeOf(service.unfileReturn(1, '2026-01-01'))).toBe(
      SalesTaxError.TAX_PERIOD_NOT_FILED,
    );
  });

  it('adjusting locks the agency row before checking the filing, and uses the outer (idempotency) transaction', async () => {
    const { service, agencyModel, outerTrxSeen } = setup({ filed: true });
    const outer = { id: 'idempotency' };
    const code = await codeOf(
      service.createAdjustment(
        {
          agencyId: 1,
          periodStart: '2026-01-01',
          adjustmentDate: '2026-02-01',
          amount: 5,
          accountId: 7,
          reason: 'other',
        } as any,
        outer as any,
      ),
    );
    expect(code).toBe(SalesTaxError.TAX_PERIOD_FILED);
    expect(outerTrxSeen).toEqual([outer]);
    expect(agencyModel.queries[0][0][1][0]).toBe(outer);
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
  });

  it('creating a payment uses the outer (idempotency) transaction and locks the agency', async () => {
    const { service, agencyModel, outerTrxSeen } = setup();
    const outer = { id: 'idempotency' };
    await codeOf(
      service.createPayment(
        {
          agencyId: 1,
          periodStart: '2026-01-01',
          paymentDate: '2026-02-01',
          amount: 5,
          bankAccountId: 7,
        } as any,
        () => {},
        outer as any,
      ),
    );
    expect(outerTrxSeen).toEqual([outer]);
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
  });

  it('voiding an adjustment locks the agency row before checking the filing', async () => {
    const doc = {
      id: 3,
      type: 'adjustment',
      agencyId: 1,
      periodStart: '2026-01-01',
      date: '2026-02-01',
    };
    const { service, agencyModel } = setup({ filed: true, doc });
    const code = await codeOf(service.voidPayment(3, {}, () => {}));
    expect(code).toBe(SalesTaxError.TAX_PERIOD_FILED);
    expect(has(agencyModel.queries[0], 'forUpdate')).toBe(true);
  });
});

describe('C2 voiding a tax payment or adjustment: per-kind permission', () => {
  const doc = (type: string) => ({
    id: 3,
    type,
    agencyId: 1,
    periodStart: '2026-01-01',
    date: '2026-02-01',
  });

  it('the service authorizes the loaded kind before locking or posting anything', async () => {
    const { service, agencyModel } = setup({ doc: doc('adjustment') });
    const authorize = jest.fn(() => {
      throw Object.assign(new Error('no'), { status: 403 });
    });
    await expect(service.voidPayment(3, {}, authorize)).rejects.toMatchObject({
      status: 403,
    });
    expect(authorize).toHaveBeenCalledWith('adjustment');
    expect(agencyModel.queries).toHaveLength(0);
  });

  it('an adjustment needs ManualJournal Delete; a payment needs Cashflow Delete', () => {
    expect(voidAbilityFor('adjustment')).toEqual({
      ability: 'Delete',
      subject: 'ManualJournal',
    });
    expect(voidAbilityFor('payment')).toEqual({
      ability: 'Delete',
      subject: 'Cashflow',
    });
  });

  it("the controller checks the request's ability for the loaded kind (403 otherwise)", async () => {
    const svc = { voidPayment: jest.fn(async () => ({})) };
    const controller = new ObSalesTaxController(svc as any);
    const can = jest.fn(
      (action: string, subject: string) =>
        action === 'Delete' && subject === 'Cashflow',
    );
    await controller.voidPayment(3, {}, { ability: { can } } as any);
    const authorize = (svc.voidPayment.mock.calls[0] as any[])[2];
    expect(() => authorize('payment')).not.toThrow();
    expect(() => authorize('adjustment')).toThrow(ForbiddenException);
    expect(can).toHaveBeenCalledWith('Delete', 'ManualJournal');
  });
});

describe('C2 filing a return through a tax payment needs TaxRate Edit', () => {
  const dto = (fileReturn?: boolean) =>
    ({
      agencyId: 1,
      periodStart: '2026-01-01',
      paymentDate: '2026-02-01',
      amount: 5,
      bankAccountId: 7,
      fileReturn,
    }) as any;
  const deny = () => {
    throw new ForbiddenException('no');
  };
  /** A service whose bank lookup succeeds, with GL posting and filing stubbed out. */
  const ready = () => {
    const ctx = setup();
    (ctx.service as any).accountModel = fakeModel((calls) =>
      has(calls, 'findById')
        ? {
            id: 7,
            active: true,
            accountType: ACCOUNT_TYPE.BANK,
            currencyCode: 'USD',
          }
        : [],
    );
    jest.spyOn(ctx.service as any, 'postDoc').mockResolvedValue(undefined);
    jest.spyOn(ctx.service, 'getPayment').mockResolvedValue({} as any);
    const file = jest
      .spyOn(ctx.service as any, 'fileInTransaction')
      .mockResolvedValue(undefined);
    return { ...ctx, file };
  };

  it('fileReturn without Edit is rejected before any transaction or write', async () => {
    const { service, agencyModel, paymentModel, filingModel, outerTrxSeen } =
      setup();
    const authorizeFiling = jest.fn(deny);
    await expect(
      service.createPayment(dto(true), authorizeFiling),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(authorizeFiling).toHaveBeenCalledTimes(1);
    expect(outerTrxSeen).toHaveLength(0);
    expect(agencyModel.queries).toHaveLength(0);
    expect(paymentModel.queries).toHaveLength(0);
    expect(filingModel.queries).toHaveLength(0);
  });

  it('fileReturn with Edit records the payment and files the period', async () => {
    const { service, paymentModel, file } = ready();
    const authorizeFiling = jest.fn();
    await service.createPayment(dto(true), authorizeFiling);
    expect(authorizeFiling).toHaveBeenCalledTimes(1);
    expect(paymentModel.queries.some((c) => has(c, 'insertAndFetch'))).toBe(
      true,
    );
    expect(file).toHaveBeenCalledTimes(1);
  });

  it('a payment without fileReturn does not ask for Edit', async () => {
    const { service, paymentModel, file } = ready();
    const authorizeFiling = jest.fn(deny);
    await service.createPayment(dto(false), authorizeFiling);
    await service.createPayment(dto(undefined), authorizeFiling);
    expect(authorizeFiling).not.toHaveBeenCalled();
    expect(file).not.toHaveBeenCalled();
    expect(
      paymentModel.queries.filter((c) => has(c, 'insertAndFetch')),
    ).toHaveLength(2);
  });

  it("the controller checks the request's TaxRate Edit ability (403 otherwise)", async () => {
    const svc = { createPayment: jest.fn(async () => ({})) };
    const controller = new ObSalesTaxController(svc as any);
    const req = (canEdit: boolean) =>
      ({
        ability: {
          can: jest.fn(
            (action: string, subject: string) =>
              canEdit || !(action === 'Edit' && subject === 'TaxRate'),
          ),
        },
      }) as any;
    const denied = req(false);
    await controller.createPayment(dto(true), denied);
    const authorize = (svc.createPayment.mock.calls[0] as any[])[1];
    expect(() => authorize()).toThrow(ForbiddenException);
    expect(denied.ability.can).toHaveBeenCalledWith('Edit', 'TaxRate');
    await controller.createPayment(dto(true), req(true));
    const allowed = (svc.createPayment.mock.calls[1] as any[])[1];
    expect(() => allowed()).not.toThrow();
  });
});

describe('C2 SalesTaxService: purchase tax (US sales tax, no input credit)', () => {
  it('excludes bill and vendor-credit tax from collected and reports it as purchase_tax', async () => {
    const { service, transactionModel } = setup();
    const res: any = await service.getLiability({});
    const grouped = transactionModel.queries.find((c) => has(c, 'groupBy'))!;
    const excluded = grouped.find(([m]) => m === 'whereNotIn')![1][1];
    expect(excluded).toEqual(
      expect.arrayContaining(['Bill', 'BillPayment', 'VendorCredit']),
    );
    const purchaseOnly = transactionModel.queries.filter((c) =>
      c.some(
        ([m, a]) =>
          m === 'whereIn' && a[0] === 'reference_type' && a[1].includes('Bill'),
      ),
    );
    expect(purchaseOnly).toHaveLength(1);
    expect(res.purchaseTax).toBe(0);
    expect(res.ledgerBalance).toBe(0);
  });
});

describe('C2 ObSalesTaxController: route protection', () => {
  const proto = ObSalesTaxController.prototype as any;
  const meta = (key: unknown, name: string) =>
    Reflect.getMetadata(key, proto[name]);

  it('payments and adjustments are idempotent create routes', () => {
    expect(meta(IDEMPOTENT_ROUTE, 'createPayment')).toBe(true);
    expect(meta(IDEMPOTENT_ROUTE, 'createAdjustment')).toBe(true);
  });

  it('paying and voiding also need a banking (Cashflow) permission', () => {
    const subjects = (name: string) =>
      meta(REQUIRED_PERMISSION_KEY, name).map((p: any) => p.subject);
    expect(subjects('createPayment')).toEqual(['TaxRate', 'Cashflow']);
    // Voiding checks its second ability once the record's kind is known (see below).
    expect(subjects('voidPayment')).toEqual(['TaxRate']);
    // An adjustment posts a journal entry, so it needs ManualJournal Create.
    expect(subjects('createAdjustment')).toEqual(['TaxRate', 'ManualJournal']);
  });
});

describe('C2 sales tax GL rows with branches on', () => {
  const committed = (ledgerStorage: { commit: jest.Mock }) =>
    (ledgerStorage.commit.mock.calls[0] as any[])[0].entries.map(
      (e: any) => e.branchId,
    );
  const payment = {
    id: 3,
    type: 'payment',
    agencyId: 1,
    periodStart: '2026-01-01',
    date: '2026-04-15',
    amount: 40,
    currencyCode: 'USD',
    bankAccountId: 7,
  };

  it('posts a new adjustment on the primary branch', async () => {
    const adjustment = {
      id: 4,
      type: 'adjustment',
      agencyId: 1,
      periodStart: '2026-01-01',
      date: '2026-02-01',
      amount: 10,
      currencyCode: 'USD',
      accountId: 60,
    };
    const { service, ledgerStorage } = setup({
      doc: adjustment,
      account: {
        id: 60,
        active: true,
        accountType: ACCOUNT_TYPE.EXPENSE,
        currencyCode: 'USD',
        accountNormal: 'debit',
      },
      dims: primaryDimensionsFor({ branches: true }).service,
    });
    await service.createAdjustment({
      agencyId: 1,
      adjustmentDate: '2026-02-01',
      periodStart: '2026-01-01',
      amount: 10,
      accountId: 60,
      reason: 'rounding',
    } as any);
    expect(committed(ledgerStorage)).toEqual([PRIMARY_BRANCH, PRIMARY_BRANCH]);
  });

  it("a void reverses on the original rows' branch", async () => {
    const { service, ledgerStorage } = setup({
      doc: payment,
      dims: primaryDimensionsFor({ branches: true, existing: { branchId: 9 } })
        .service,
    });
    await service.voidPayment(3, {}, () => {});
    expect(committed(ledgerStorage)).toEqual([9, 9]);
  });

  it('a void of rows posted with no branch stays without one', async () => {
    const { service, ledgerStorage } = setup({
      doc: payment,
      dims: primaryDimensionsFor({
        branches: true,
        existing: { branchId: null },
      }).service,
    });
    await service.voidPayment(3, {}, () => {});
    expect(committed(ledgerStorage)).toEqual([undefined, undefined]);
  });
});
