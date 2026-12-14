import {
  PeriodLockContext,
  TaxHit,
  agenciesOfRate,
  dtoHits,
  engineDate,
  findFiledPeriod,
} from './SalesTaxPeriodLock';
import * as moment from 'moment';
import { SalesTaxPeriodLockSubscriber } from './SalesTaxPeriodLock.subscriber';

// Agency 1 (accrual) owns rate 10, agency 2 (cash) owns rate 11; rate 30 combines 10 + 11.
const ctx = (filings: PeriodLockContext['filings']): PeriodLockContext => ({
  rateAgency: { 10: 1, 11: 2 },
  components: {
    30: [
      { taxRateId: 10, rate: 5 },
      { taxRateId: 11, rate: 2 },
    ],
  },
  agencyBasis: { 1: 'accrual', 2: 'cash' },
  filings,
});
const Q1_A1 = {
  agencyId: 1,
  periodStart: '2026-01-01',
  periodEnd: '2026-03-31',
};
const Q1_A2 = {
  agencyId: 2,
  periodStart: '2026-01-01',
  periodEnd: '2026-03-31',
};

describe('C2 tax return lock: findFiledPeriod', () => {
  it('finds a hit inside a filed period of the rate agency', () => {
    const hit = findFiledPeriod(
      [{ taxRateId: 10, date: '2026-02-15', basis: 'accrual' }],
      ctx([Q1_A1]),
    );
    expect(hit).toEqual({
      agencyId: 1,
      periodStart: '2026-01-01',
      periodEnd: '2026-03-31',
      date: '2026-02-15',
      taxRateId: 10,
    });
  });

  it('includes both period boundaries', () => {
    const c = ctx([Q1_A1]);
    expect(
      findFiledPeriod([{ taxRateId: 10, date: '2026-01-01', basis: null }], c),
    ).not.toBeNull();
    expect(
      findFiledPeriod([{ taxRateId: 10, date: '2026-03-31', basis: null }], c),
    ).not.toBeNull();
    expect(
      findFiledPeriod([{ taxRateId: 10, date: '2026-04-01', basis: null }], c),
    ).toBeNull();
  });

  it("ignores another agency's filed period", () => {
    expect(
      findFiledPeriod(
        [{ taxRateId: 11, date: '2026-02-15', basis: 'cash' }],
        ctx([Q1_A1]),
      ),
    ).toBeNull();
  });

  it("only counts a hit in the agency's reporting basis", () => {
    // Accrual invoice tax does not touch a cash-basis agency's filed period.
    expect(
      findFiledPeriod(
        [{ taxRateId: 11, date: '2026-02-15', basis: 'accrual' }],
        ctx([Q1_A2]),
      ),
    ).toBeNull();
    expect(
      findFiledPeriod(
        [{ taxRateId: 11, date: '2026-02-15', basis: 'cash' }],
        ctx([Q1_A2]),
      ),
    ).not.toBeNull();
    // A null basis counts in both.
    expect(
      findFiledPeriod(
        [{ taxRateId: 11, date: '2026-02-15', basis: null }],
        ctx([Q1_A2]),
      ),
    ).not.toBeNull();
  });

  it("maps a combined rate to its components' agencies", () => {
    expect(agenciesOfRate(30, ctx([]))).toEqual([1, 2]);
    const hit = findFiledPeriod(
      [{ taxRateId: 30, date: '2026-02-15', basis: 'accrual' }],
      ctx([Q1_A1]),
    );
    expect(hit?.agencyId).toBe(1);
  });

  it('ignores rates with no agency', () => {
    expect(agenciesOfRate(99, ctx([]))).toEqual([]);
    expect(
      findFiledPeriod(
        [{ taxRateId: 99, date: '2026-02-15', basis: null }],
        ctx([Q1_A1]),
      ),
    ).toBeNull();
  });

  it('dtoHits takes each distinct rate once and skips lines with no rate', () => {
    expect(
      dtoHits(
        [{ taxRateId: 10 }, { taxRateId: 10 }, {}, { taxRateId: null }],
        new Date('2026-02-15T12:00:00'),
        'accrual',
      ),
    ).toEqual([{ taxRateId: 10, date: '2026-02-15', basis: 'accrual' }]);
    expect(dtoHits([{ taxRateId: 10 }], undefined, 'accrual')).toEqual([]);
  });
});

describe('C2 tax return lock: DTO date normalisation', () => {
  // The engine stores DTO dates as moment(value).format('YYYY-MM-DD') (formatDateFields).
  const engine = (v: string) => moment(v).format('YYYY-MM-DD');

  it('normalises a non-padded date like the engine', () => {
    expect(engineDate('2026-3-5')).toBe(engine('2026-3-5'));
    expect(engineDate('2026-3-5')).toBe('2026-03-05');
  });

  it('normalises an ISO datetime with an offset like the engine', () => {
    const v = '2026-03-31T23:30:00-05:00';
    expect(engineDate(v)).toBe(engine(v));
    expect(engineDate(v)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('a non-padded date inside a filed period is still caught', () => {
    const hits = dtoHits([{ taxRateId: 10 }], '2026-3-5', 'accrual');
    expect(findFiledPeriod(hits, ctx([Q1_A1]))?.date).toBe('2026-03-05');
  });

  it('an offset datetime lands on the day the engine stores, inside or outside the period', () => {
    const v = '2026-03-31T23:30:00-05:00';
    const hit = findFiledPeriod(
      dtoHits([{ taxRateId: 10 }], v, 'accrual'),
      ctx([Q1_A1]),
    );
    expect(hit === null).toBe(engine(v) > '2026-03-31');
  });

  it('rejects an unparseable date with SALES_TAX_DATE_INVALID', () => {
    for (const bad of ['not a date', '2026-13-45', '']) {
      let code: string | null = null;
      try {
        dtoHits([{ taxRateId: 10 }], bad || ' ', 'accrual');
      } catch (e: any) {
        code = e.errorType;
      }
      expect(code).toBe('SALES_TAX_DATE_INVALID');
    }
  });
});

describe('C2 tax return lock: subscriber', () => {
  const setup = (posted: TaxHit[] = [], invoiceRates: number[] = [10]) => {
    const calls: TaxHit[][] = [];
    const lock: any = {
      assertOpen: jest.fn(async (hits: TaxHit[]) => {
        calls.push(hits);
      }),
      invoicePostedHits: jest.fn(async () => posted),
      postedHits: jest.fn(async () => posted),
      invoiceRateIds: jest.fn(async () => invoiceRates),
    };
    return { sub: new SalesTaxPeriodLockSubscriber(lock), lock, calls };
  };
  const trx: any = {};

  it('checks a delivered new invoice on its date, accrual basis', async () => {
    const { sub, calls } = setup();
    await sub.onInvoiceCreating({
      saleInvoiceDTO: {
        delivered: true,
        invoiceDate: '2026-02-15',
        entries: [{ taxRateId: 10 }],
      },
      trx,
    } as any);
    expect(calls[0]).toEqual([
      { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
    ]);
  });

  it('skips a draft invoice (it posts nothing)', async () => {
    const { sub, lock } = setup();
    await sub.onInvoiceCreating({
      saleInvoiceDTO: { delivered: false, invoiceDate: '2026-02-15' },
      trx,
    } as any);
    expect(lock.assertOpen).not.toHaveBeenCalled();
  });

  it('checks an edit before and after, including cash rows of applied payments', async () => {
    const posted: TaxHit[] = [
      { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
      { taxRateId: 10, date: '2026-03-02', basis: 'cash' },
    ];
    const { sub, calls } = setup(posted);
    await sub.onInvoiceEditing({
      oldSaleInvoice: { id: 7, isDelivered: true },
      saleInvoiceDTO: {
        invoiceDate: '2026-05-01',
        entries: [{ taxRateId: 11 }],
      },
      trx,
    } as any);
    expect(calls[0]).toEqual([
      ...posted,
      { taxRateId: 11, date: '2026-05-01', basis: 'accrual' },
      { taxRateId: 11, date: '2026-03-02', basis: 'cash' },
    ]);
  });

  it('checks a deleted invoice against what it posted', async () => {
    const posted: TaxHit[] = [
      { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
    ];
    const { sub, calls, lock } = setup(posted);
    await sub.onInvoiceDeleting({ oldSaleInvoice: { id: 7 }, trx } as any);
    expect(lock.invoicePostedHits).toHaveBeenCalledWith(7, trx);
    expect(calls[0]).toEqual(posted);
  });

  it('checks delivering a draft on the invoice date', async () => {
    const { sub, calls } = setup([], [10, 11]);
    await sub.onInvoiceDelivering({
      oldSaleInvoice: { id: 7, invoiceDate: '2026-02-15' },
      trx,
    } as any);
    expect(calls[0]).toEqual([
      { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
      { taxRateId: 11, date: '2026-02-15', basis: 'accrual' },
    ]);
  });

  it("checks a new payment received with the paid invoices' rates, cash basis", async () => {
    const { sub, calls, lock } = setup([], [10]);
    await sub.onPaymentCreating({
      paymentReceiveDTO: {
        paymentDate: '2026-02-20',
        entries: [{ invoiceId: 7 }, { invoiceId: 7 }, { invoiceId: 8 }],
      },
      trx,
    } as any);
    expect(lock.invoiceRateIds).toHaveBeenCalledWith([7, 8], trx);
    expect(calls[0]).toEqual([
      { taxRateId: 10, date: '2026-02-20', basis: 'cash' },
    ]);
  });

  it('checks an edited payment before and after; a deleted one before', async () => {
    const posted: TaxHit[] = [
      { taxRateId: 10, date: '2026-02-20', basis: 'cash' },
    ];
    const { sub, calls } = setup(posted, [10]);
    await sub.onPaymentEditing({
      oldPaymentReceive: { id: 3 },
      paymentReceiveDTO: {
        paymentDate: '2026-04-02',
        entries: [{ invoiceId: 7 }],
      },
      trx,
    } as any);
    expect(calls[0]).toEqual([
      ...posted,
      { taxRateId: 10, date: '2026-04-02', basis: 'cash' },
    ]);
    await sub.onPaymentDeleting({ oldPaymentReceive: { id: 3 }, trx } as any);
    expect(calls[1]).toEqual(posted);
  });

  it('propagates the lock error so the engine transaction rolls back', async () => {
    const { sub, lock } = setup();
    lock.assertOpen.mockRejectedValueOnce(
      Object.assign(new Error('x'), { errorType: 'SALES_TAX_PERIOD_FILED' }),
    );
    await expect(
      sub.onInvoiceCreating({
        saleInvoiceDTO: {
          delivered: true,
          invoiceDate: '2026-02-15',
          entries: [{ taxRateId: 10 }],
        },
        trx,
      } as any),
    ).rejects.toMatchObject({ errorType: 'SALES_TAX_PERIOD_FILED' });
  });
});
