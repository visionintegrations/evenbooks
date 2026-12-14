import { BillApprovalsService, billTotals } from './BillApprovals.service';
import { BillApprovalGateSubscriber } from './BillApprovalGate.subscriber';
import { runWithBillApprovalBypass } from './BillApprovals.context';
import { BillApprovalSettings } from './BillApprovals.rules';
import { Bill } from '@/modules/Bills/models/Bill';

/** A query-builder stand-in: every method chains; awaiting it resolves `result()`. */
const chain = (result: () => unknown, calls: any[] = []) => {
  const b: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'then') {
          return (res: any, rej: any) =>
            Promise.resolve().then(result).then(res, rej);
        }
        return (...args: unknown[]) => {
          calls.push([prop, ...args]);
          if (prop === 'insertAndFetch') {
            const row = { id: calls.length, ...(args[0] as object) };
            inserted.push(row);
            return Promise.resolve(row);
          }
          return b;
        };
      },
    },
  );
  return b;
};

let inserted: any[] = [];

const PENDING = {
  status: 'pending',
  amount: '2500.000',
  baseAmount: '2500.000',
  vendorId: 3,
  currencyCode: 'USD',
};

const settingsOn: BillApprovalSettings = {
  enabled: true,
  threshold: '1000.00',
  allowSelfApproval: false,
};

const makeBill = (over: Record<string, unknown> = {}) => ({
  id: 7,
  vendorId: 3,
  total: 2500,
  exchangeRate: 1,
  currencyCode: 'USD',
  userId: 1,
  openedAt: null as string | null,
  billDate: '2026-03-01',
  ...over,
});

const setup = (opts: {
  bill: ReturnType<typeof makeBill>;
  latest?: any;
  actor?: number;
  settings?: BillApprovalSettings;
  /** user_id on the bill's `created` audit-log row (the original creator). */
  creator?: number | null;
}) => {
  inserted = [];
  const state = { bill: opts.bill, latest: opts.latest };
  const openBill = jest.fn(async () => {
    state.bill = { ...state.bill, openedAt: '2026-03-02 10:00:00' };
  });
  const uow = { withTransaction: jest.fn((work: any) => work('TRX')) };
  const cls = { get: jest.fn(() => opts.actor ?? 2) };
  const settings = { read: jest.fn(async () => opts.settings ?? settingsOn) };
  const billModel = () => ({ query: () => chain(() => state.bill) });
  const approvalModel = () => ({
    query: () =>
      chain(() =>
        inserted.length ? inserted[inserted.length - 1] : state.latest,
      ),
  });
  const service = new BillApprovalsService(
    uow as any,
    cls as any,
    settings as any,
    { openBill } as any,
    billModel as any,
    approvalModel as any,
    (() => ({
      query: () =>
        chain(() =>
          opts.creator === undefined ? undefined : { userId: opts.creator },
        ),
    })) as any,
  );
  return { service, openBill, uow };
};

describe('Evenbooks M7.4b BillApprovalsService', () => {
  it('approve appends an approved row and opens the bill in the same transaction', async () => {
    const { service, openBill } = setup({
      bill: makeBill(),
      latest: { ...PENDING, requestedBy: 1 },
    });
    const res = await service.approve(7, 'ok');
    expect(openBill).toHaveBeenCalledTimes(1);
    expect(openBill).toHaveBeenCalledWith(7, 'TRX');
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      billId: 7,
      status: 'approved',
      amount: '2500.000',
      baseAmount: '2500.000',
      decidedBy: 2,
      note: 'ok',
    });
    expect(res.alreadyApproved).toBe(false);
  });

  it('a second approve on the approved, open bill posts nothing (idempotent)', async () => {
    const { service, openBill } = setup({
      bill: makeBill({ openedAt: '2026-03-02 10:00:00' }),
      latest: { status: 'approved', amount: '2500.000' },
    });
    const res = await service.approve(7);
    expect(openBill).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(0);
    expect(res.alreadyApproved).toBe(true);
  });

  it('refuses self-approval by default, allows it when the org setting is on', async () => {
    const a = setup({
      bill: makeBill({ userId: 2 }),
      latest: { ...PENDING, amount: '2500', requestedBy: 2 },
      actor: 2,
    });
    await expect(a.service.approve(7)).rejects.toMatchObject({
      errorType: 'BILL_APPROVAL_SELF_FORBIDDEN',
      httpStatus: 403,
    });
    expect(a.openBill).not.toHaveBeenCalled();

    const b = setup({
      bill: makeBill({ userId: 2 }),
      latest: { ...PENDING, amount: '2500', requestedBy: 2 },
      actor: 2,
      settings: { ...settingsOn, allowSelfApproval: true },
    });
    await b.service.approve(7);
    expect(b.openBill).toHaveBeenCalledTimes(1);
  });

  it('approve refuses when the bill no longer matches the pending request (tampered amount, vendor, currency)', async () => {
    for (const latest of [
      { ...PENDING, amount: '2000.000', baseAmount: '2000.000' },
      { ...PENDING, vendorId: 4 },
      { ...PENDING, currencyCode: 'EUR' },
      { ...PENDING, baseAmount: '2400.000' },
    ]) {
      const { service, openBill } = setup({ bill: makeBill(), latest });
      await expect(service.approve(7)).rejects.toMatchObject({
        errorType: 'BILL_APPROVAL_STALE',
        httpStatus: 409,
      });
      expect(openBill).not.toHaveBeenCalled();
      expect(inserted).toHaveLength(0);
    }
  });

  it('the last editor (bills.user_id) counts as a self-approver', async () => {
    const { service, openBill } = setup({
      bill: makeBill({ userId: 5 }),
      latest: { ...PENDING, requestedBy: 9 },
      actor: 5,
    });
    await expect(service.approve(7)).rejects.toMatchObject({
      errorType: 'BILL_APPROVAL_SELF_FORBIDDEN',
    });
    expect(openBill).not.toHaveBeenCalled();
  });

  it('the original creator (audit log) cannot approve after someone else edited and submitted the bill', async () => {
    const a = setup({
      bill: makeBill({ userId: 5 }),
      latest: { ...PENDING, requestedBy: 5 },
      actor: 4,
      creator: 4,
    });
    await expect(a.service.approve(7)).rejects.toMatchObject({
      errorType: 'BILL_APPROVAL_SELF_FORBIDDEN',
    });
    expect(a.openBill).not.toHaveBeenCalled();
    const b = setup({
      bill: makeBill({ userId: 5 }),
      latest: { ...PENDING, requestedBy: 5 },
      actor: 4,
      creator: 4,
      settings: { ...settingsOn, allowSelfApproval: true },
    });
    await b.service.approve(7);
    expect(b.openBill).toHaveBeenCalledTimes(1);
  });

  it('approve without a pending request is refused', async () => {
    const { service, openBill } = setup({
      bill: makeBill(),
      latest: { status: 'rejected' },
    });
    await expect(service.approve(7)).rejects.toMatchObject({
      errorType: 'BILL_APPROVAL_NOT_PENDING',
      httpStatus: 409,
    });
    expect(openBill).not.toHaveBeenCalled();
  });

  it('reject needs a reason, posts nothing and leaves the bill a draft', async () => {
    const { service, openBill } = setup({
      bill: makeBill(),
      latest: { ...PENDING, requestedBy: 1 },
    });
    await expect(service.reject(7, '  ')).rejects.toMatchObject({
      errorType: 'BILL_APPROVAL_NOTE_REQUIRED',
    });
    const res = await service.reject(7, 'Wrong amount');
    expect(openBill).not.toHaveBeenCalled();
    expect(inserted[0]).toMatchObject({
      status: 'rejected',
      note: 'Wrong amount',
    });
    expect(res.opened).toBe(false);
  });

  it('submit refuses a posted bill and does not duplicate a pending request', async () => {
    const open = setup({ bill: makeBill({ openedAt: '2026-01-01' }) });
    await expect(open.service.submit(7)).rejects.toMatchObject({
      errorType: 'BILL_NOT_DRAFT',
    });
    const pending = setup({
      bill: makeBill(),
      latest: { status: 'pending' },
    });
    await pending.service.submit(7);
    expect(inserted).toHaveLength(0);
    const fresh = setup({ bill: makeBill() });
    await fresh.service.submit(7);
    expect(inserted[0]).toMatchObject({ status: 'pending', requestedBy: 2 });
  });
});

describe('Evenbooks M7.4b BillApprovalGateSubscriber', () => {
  const gate = (opts: {
    settings?: BillApprovalSettings;
    projectedTotal?: number;
    projectedRate?: number;
    projectedCurrency?: string;
    latest?: any;
    canApprove?: boolean;
    /** Project through the real Bill model (its `total` getter), as the engine does. */
    realModel?: boolean;
    /** The bill row as re-read (locked) inside the transaction. */
    fresh?: any;
  }) => {
    const freshCalls: any[] = [];
    const appended: any[] = [];
    const approvals = {
      latest: jest.fn(async () => opts.latest),
      append: jest.fn(
        async (bill: any, status: string, _trx: any, extra: any) => {
          const r = { billId: bill.id, status, ...extra };
          appended.push(r);
          return r;
        },
      ),
    };
    const lockGuard = { transactionLockingGuard: jest.fn(async () => {}) };
    const transformer = {
      billDTOToModel: jest.fn(async () => ({
        amount: opts.projectedTotal ?? 2500,
        exchangeRate: opts.projectedRate ?? 1,
        vendorId: 3,
        currencyCode: opts.projectedCurrency ?? 'USD',
      })),
    };
    const billModel = opts.realModel
      ? () => Bill
      : () => ({
          fromJson: (o: any) => ({ ...o, total: o.amount }),
          query: () => chain(() => opts.fresh, freshCalls),
        });
    const vendorModel = () => ({ query: () => chain(() => ({ id: 3 })) });
    const sub = new BillApprovalGateSubscriber(
      { get: () => 2 } as any,
      { read: async () => opts.settings ?? settingsOn } as any,
      approvals as any,
      transformer as any,
      lockGuard as any,
      {
        getAbilityForUser: async () => ({ can: () => !!opts.canApprove }),
      } as any,
      billModel as any,
      vendorModel as any,
    );
    return { sub, appended, lockGuard, freshCalls };
  };

  it('creating an open bill at/over the threshold is refused; a draft or a small bill is not', async () => {
    const { sub } = gate({});
    await expect(
      sub.onCreating({
        billDTO: { open: true, vendorId: 3 } as any,
        trx: {} as any,
      }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    await sub.onCreating({
      billDTO: { open: false, vendorId: 3 } as any,
      trx: {} as any,
    });
    const small = gate({ projectedTotal: 999.99 });
    await small.sub.onCreating({
      billDTO: { open: true, vendorId: 3 } as any,
      trx: {} as any,
    });
  });

  it('a tiny client exchange rate does not take a bill under the threshold (base or foreign currency)', async () => {
    for (const projectedCurrency of ['USD', 'EUR']) {
      const { sub } = gate({
        projectedTotal: 50000,
        projectedRate: 0.0001,
        projectedCurrency,
        settings: { ...settingsOn, baseCurrency: 'USD' },
      });
      await expect(
        sub.onCreating({
          billDTO: { open: true, vendorId: 3 } as any,
          trx: {} as any,
        }),
      ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    }
  });

  it('an imported bill bypasses the gate and records the reason', async () => {
    const { sub, appended } = gate({});
    await runWithBillApprovalBypass('Imported from qbo-csv', async () => {
      await sub.onCreating({
        billDTO: { open: true, vendorId: 3 } as any,
        trx: {} as any,
      });
      await sub.onCreated({
        bill: { id: 9, total: 2500, exchangeRate: 1, openedAt: 'x' } as any,
        billDTO: {} as any,
        trx: {} as any,
      });
    });
    expect(appended).toEqual([
      expect.objectContaining({
        billId: 9,
        status: 'bypassed',
        note: 'Imported from qbo-csv by user 2',
      }),
    ]);
  });

  it('opening runs the closing-date guard and needs an approval', async () => {
    const oldBill = {
      id: 7,
      total: 2500,
      exchangeRate: 1,
      vendorId: 3,
      currencyCode: 'USD',
      billDate: '2026-01-05',
    };
    const { sub, lockGuard } = gate({
      latest: { status: 'pending', amount: '2500' },
      fresh: oldBill,
    });
    await expect(
      sub.onOpening({ oldBill: oldBill as any, trx: {} as any }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    expect(lockGuard.transactionLockingGuard).toHaveBeenCalledWith(
      '2026-01-05',
    );

    const ok = gate({
      latest: { ...PENDING, status: 'approved' },
      fresh: oldBill,
    });
    await ok.sub.onOpening({ oldBill: oldBill as any, trx: {} as any });

    const off = gate({
      settings: { ...settingsOn, enabled: false },
      fresh: oldBill,
    });
    await off.sub.onOpening({ oldBill: oldBill as any, trx: {} as any });
    expect(off.lockGuard.transactionLockingGuard).toHaveBeenCalled();
  });

  it('opening gates the bill row re-read FOR UPDATE in the transaction, not the stale pre-transaction read', async () => {
    // Race: OpenBill read the draft at 500 (approved for 500); a concurrent PUT then raised it to 2,500.
    const stale = {
      id: 7,
      total: 500,
      exchangeRate: 1,
      vendorId: 3,
      currencyCode: 'USD',
      billDate: '2026-01-05',
    };
    const approvedFor500 = {
      ...PENDING,
      status: 'approved',
      amount: '500.000',
      baseAmount: '500.000',
    };
    const raced = gate({
      latest: approvedFor500,
      fresh: { ...stale, total: 2500 },
    });
    await expect(
      raced.sub.onOpening({ oldBill: stale as any, trx: 'TRX' as any }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    expect(raced.freshCalls).toEqual(
      expect.arrayContaining([['findById', 7], ['forUpdate']]),
    );

    // Opened meanwhile by another call: refused, so the GL is not written twice.
    const opened = gate({
      latest: approvedFor500,
      fresh: { ...stale, openedAt: '2026-01-06 10:00:00' },
    });
    await expect(
      opened.sub.onOpening({ oldBill: stale as any, trx: 'TRX' as any }),
    ).rejects.toMatchObject({ errorType: 'BILL_ALREADY_OPEN' });

    // Deleted meanwhile: refused (fails closed).
    const gone = gate({ latest: approvedFor500, fresh: undefined });
    await expect(
      gone.sub.onOpening({ oldBill: stale as any, trx: 'TRX' as any }),
    ).rejects.toBeDefined();
  });

  it('an imported bill below the threshold still records the bypass (audit row whatever the amount)', async () => {
    const { sub, appended } = gate({});
    await runWithBillApprovalBypass('Imported from qbo', async () => {
      await sub.onCreated({
        bill: { id: 12, total: 400, exchangeRate: 1, openedAt: 'x' } as any,
        billDTO: {} as any,
        trx: {} as any,
      });
    });
    expect(appended).toEqual([
      expect.objectContaining({ billId: 12, status: 'bypassed' }),
    ]);
  });

  it('editing a posted bill above its approved amount: refused, or auto-approved for an approver', async () => {
    const oldBill = {
      id: 7,
      total: 1500,
      exchangeRate: 1,
      vendorId: 3,
      currencyCode: 'USD',
      openedAt: 'x',
    };
    const latest = {
      ...PENDING,
      status: 'approved',
      amount: '1500',
      baseAmount: '1500',
    };
    const { sub } = gate({ projectedTotal: 1800, latest });
    await expect(
      sub.onEditing({
        oldBill: oldBill as any,
        billDTO: { vendorId: 3, open: true } as any,
        trx: {} as any,
      }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });

    const approver = gate({
      projectedTotal: 1800,
      latest,
      canApprove: true,
      settings: { ...settingsOn, allowSelfApproval: true },
    });
    await approver.sub.onEditing({
      oldBill: oldBill as any,
      billDTO: { vendorId: 3, open: true } as any,
      trx: {} as any,
    });
    expect(approver.appended[0]).toMatchObject({
      status: 'approved',
      billId: 7,
    });
  });

  it('editing a pending draft withdraws the request (even with approvals off)', async () => {
    const draft = {
      id: 7,
      total: 2500,
      exchangeRate: 1,
      vendorId: 3,
      currencyCode: 'USD',
      openedAt: null,
    };
    for (const settings of [settingsOn, { ...settingsOn, enabled: false }]) {
      const { sub, appended } = gate({
        latest: { ...PENDING, requestedBy: 1 },
        settings,
      });
      await sub.onEditing({
        oldBill: draft as any,
        billDTO: { vendorId: 3, open: false } as any,
        trx: {} as any,
      });
      expect(appended).toEqual([
        expect.objectContaining({
          billId: 7,
          status: 'withdrawn',
          decidedBy: 2,
        }),
      ]);
    }
  });

  it('an edit never bypasses approval, even inside the import context', async () => {
    const draft = {
      id: 7,
      total: 2500,
      exchangeRate: 1,
      vendorId: 3,
      currencyCode: 'USD',
      openedAt: null,
    };
    const { sub, appended } = gate({});
    await runWithBillApprovalBypass('Imported from qbo-csv', async () => {
      await expect(
        sub.onEditing({
          oldBill: draft as any,
          billDTO: { vendorId: 3, open: true } as any,
          trx: {} as any,
        }),
      ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    });
    expect(appended).toHaveLength(0);
  });

  // Live-test regression: the engine's DTO has no `discount`, so the real model's `total` getter is NaN
  // (subtotal * undefined / 100), which used to read as 0 and let every bill through the gate.
  it('projects totals through the real Bill model: an open create over the threshold is refused', async () => {
    const { sub } = gate({ realModel: true });
    await expect(
      sub.onCreating({
        billDTO: { open: true, vendorId: 3 } as any,
        trx: {} as any,
      }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    const small = gate({ realModel: true, projectedTotal: 400 });
    await small.sub.onCreating({
      billDTO: { open: true, vendorId: 3 } as any,
      trx: {} as any,
    });
  });

  it('real Bill model: editing an approved, posted bill above its approved base amount is refused (self-approval off)', async () => {
    const oldBill = Bill.fromJson(
      {
        id: 7,
        amount: 3000,
        discount: 0,
        adjustment: 0,
        exchangeRate: 1,
        vendorId: 3,
        currencyCode: 'USD',
        openedAt: '2026-03-02 10:00:00',
      } as any,
      { skipValidation: true },
    );
    const latest = {
      ...PENDING,
      status: 'approved',
      amount: '3000.000',
      baseAmount: '3000.000',
    };
    const { sub, appended } = gate({
      realModel: true,
      projectedTotal: 3500,
      latest,
      canApprove: true,
    });
    await expect(
      sub.onEditing({
        oldBill,
        billDTO: { vendorId: 3, open: true } as any,
        trx: {} as any,
      }),
    ).rejects.toMatchObject({ errorType: 'BILL_APPROVAL_REQUIRED' });
    expect(appended).toHaveLength(0);
  });
});

describe('Evenbooks M7.4b recurring bills over the threshold', () => {
  const make = (projectedTotal: number, settings = settingsOn) => {
    const appended: any[] = [];
    const approvals = {
      latest: jest.fn(async () => null),
      append: jest.fn(
        async (bill: any, status: string, _t: any, extra: any) => {
          const r = { billId: bill.id, status, ...extra };
          appended.push(r);
          return r;
        },
      ),
    };
    const sub = new BillApprovalGateSubscriber(
      { get: () => 1 } as any,
      { read: async () => settings } as any,
      approvals as any,
      {
        billDTOToModel: jest.fn(async () => ({
          amount: projectedTotal,
          exchangeRate: 1,
          vendorId: 3,
          currencyCode: 'USD',
        })),
      } as any,
      { transactionLockingGuard: jest.fn(async () => {}) } as any,
      { getAbilityForUser: async () => ({ can: () => false }) } as any,
      (() => Bill) as any,
      (() => ({ query: () => chain(() => ({ id: 3 })) })) as any,
    );
    return { sub, appended };
  };

  it('saves the generated bill as a draft and submits it (pending), no error', async () => {
    const { sub, appended } = make(2500);
    const dto: any = { open: true, vendorId: 3 };
    await sub.onRecurringPreparing({
      txnType: 'bill',
      dto,
      template: { id: 11, createdBy: 5 } as any,
    });
    expect(dto.open).toBe(false);
    // The create gate no longer refuses it (it is a draft now).
    await sub.onCreating({ billDTO: dto, trx: {} as any });
    await sub.onCreated({
      bill: { id: 9, total: 2500, exchangeRate: 1, openedAt: null } as any,
      billDTO: dto,
      trx: {} as any,
    });
    expect(appended).toEqual([
      expect.objectContaining({
        billId: 9,
        status: 'pending',
        requestedBy: 5,
      }),
    ]);
  });

  it('leaves small bills, other types and approvals-off alone', async () => {
    for (const [total, type, settings] of [
      [400, 'bill', settingsOn],
      [2500, 'expense', settingsOn],
      [2500, 'bill', { ...settingsOn, enabled: false }],
    ] as const) {
      const { sub, appended } = make(total, settings);
      const dto: any = { open: true, vendorId: 3 };
      await sub.onRecurringPreparing({
        txnType: type,
        dto,
        template: { id: 11, createdBy: 5 } as any,
      });
      expect(dto.open).toBe(true);
      await sub.onCreated({
        bill: { id: 9, total, exchangeRate: 1, openedAt: 'x' } as any,
        billDTO: dto,
        trx: {} as any,
      });
      expect(appended).toHaveLength(0);
    }
  });
});

describe('Evenbooks M7.4b billTotals', () => {
  it('fails closed on a total that is not a finite number', () => {
    const t = billTotals({ total: NaN, exchangeRate: 1 } as any);
    expect(t.baseTotalMilli).toBe(Number.MAX_SAFE_INTEGER);
    expect(t.totalMilli).toBe(Number.MAX_SAFE_INTEGER);
    expect(
      billTotals({ total: 2500, exchangeRate: 1.5 } as any).baseTotalMilli,
    ).toBe(3750000);
  });

  it('uses rate 1 when the bill is in the base currency, whatever rate was entered', () => {
    const bill = { total: 1000, exchangeRate: 0.0001, currencyCode: 'USD' };
    expect(billTotals(bill as any, 'USD').baseTotalMilli).toBe(1_000_000);
    expect(
      billTotals({ ...bill, exchangeRate: 3 } as any, 'USD').baseTotalMilli,
    ).toBe(1_000_000);
    // Foreign currency keeps the entered rate (the threshold floors it at the bill amount).
    expect(
      billTotals({ ...bill, currencyCode: 'EUR' } as any, 'USD').baseTotalMilli,
    ).toBe(100);
  });
});

describe('Evenbooks M7.4b approval rows never overflow DECIMAL(13,3)', () => {
  it.each([
    ['a non-finite total', NaN],
    ['a total above DECIMAL(13,3)', 1e11],
  ])(
    'submitting a bill with %s is refused with a clear error before any write',
    async (_label, total) => {
      const { service } = setup({ bill: makeBill({ total }) });
      await expect(service.submit(7)).rejects.toMatchObject({
        errorType: 'BILL_APPROVAL_AMOUNT_INVALID',
        httpStatus: 400,
      });
      expect(inserted).toHaveLength(0);
    },
  );
});
