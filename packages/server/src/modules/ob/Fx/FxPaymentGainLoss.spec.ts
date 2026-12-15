import { of, lastValueFrom } from 'rxjs';
import {
  openDocumentRow,
  paymentGainLossRoute,
  postedGainLoss,
  previewGainLoss,
} from './fx-payment-gain-loss';
import { FxPaymentResponseInterceptor } from './FxPaymentResponse.interceptor';

/**
 * Evenbooks M8-FX slice 3: receive payment / pay bills show the realized
 * exchange gain or loss (home currency, positive = gain): a preview before
 * saving, and the posted amount on the saved payment.
 */
describe('M8-FX payment gain/loss preview', () => {
  const invoice = (total: number, rate: number) => ({ total, rate });

  it('paying a 1.10 invoice at 1.12 previews a gain of 2.00 (100 EUR)', () => {
    expect(
      previewGainLoss('receive', {
        amount: 100,
        exchangeRate: 1.12,
        entries: [{ paymentAmount: 100, doc: invoice(100, 1.1) }],
      }),
    ).toBe(200n);
  });

  it('pay bills mirrors it: a 1.10 bill paid at 1.12 is a loss of 2.00', () => {
    expect(
      previewGainLoss('pay', {
        amount: 100,
        exchangeRate: 1.12,
        entries: [{ paymentAmount: 100, doc: invoice(100, 1.1) }],
      }),
    ).toBe(-200n);
  });

  it('final payment takes the remaining home balance (R3): 40 @1.12 then 60 @1.07', () => {
    expect(
      previewGainLoss('receive', {
        amount: 60,
        exchangeRate: 1.07,
        entries: [
          {
            paymentAmount: 60,
            doc: invoice(100, 1.1),
            otherPaidAmounts: [40],
            otherCredits: [],
          },
        ],
      }),
    ).toBe(-180n);
  });

  it('the unapplied part is not a gain or loss; a home payment is 0', () => {
    expect(
      previewGainLoss('receive', {
        amount: 150,
        exchangeRate: 1.12,
        entries: [{ paymentAmount: 100, doc: invoice(100, 1.1) }],
      }),
    ).toBe(200n);
    expect(
      previewGainLoss('receive', {
        amount: 100,
        exchangeRate: 1,
        entries: [{ paymentAmount: 100, doc: invoice(100, 1) }],
      }),
    ).toBe(0n);
  });

  it('a missing amount counts as the sum applied', () => {
    expect(
      previewGainLoss('receive', {
        exchangeRate: '1.12',
        entries: [{ paymentAmount: '100', doc: invoice(100, 1.1) }],
      }),
    ).toBe(200n);
  });
});

describe('M8-FX posted gain/loss', () => {
  it('sums the Exchange Gain or Loss rows: credit - debit, 2 dp string', () => {
    expect(
      postedGainLoss(
        [
          { debit: 0, credit: 0.8 },
          { debit: '0', credit: '0.2' },
        ],
        'USD',
      ),
    ).toEqual({ amount: '1.00', currency_code: 'USD' });
    expect(postedGainLoss([{ debit: 1.8, credit: 0 }], 'USD')).toEqual({
      amount: '-1.80',
      currency_code: 'USD',
    });
  });

  it('null when nothing was posted (home payment or no difference)', () => {
    expect(postedGainLoss([], 'USD')).toBeNull();
    expect(postedGainLoss([{ debit: 1, credit: 1 }], 'USD')).toBeNull();
  });
});

describe('M8-FX payment response routes', () => {
  it.each([
    ['GET', '/api/payments-received/:id', 'receive'],
    ['POST', 'payments-received', 'receive'],
    ['PUT', '/api/payments-received/:id', 'receive'],
    ['GET', '/api/bill-payments/:billPaymentId', 'pay'],
    ['POST', '/api/bill-payments', 'pay'],
    ['PUT', '/api/bill-payments/:billPaymentId', 'pay'],
  ])('%s %s carries realized_gain_loss', (method, path, kind) => {
    expect(paymentGainLossRoute(method, path)).toBe(kind);
  });

  it.each([
    ['GET', '/api/payments-received'],
    ['DELETE', '/api/payments-received/:id'],
    ['GET', '/api/bill-payments/:billPaymentId/bills'],
    ['GET', '/api/sale-invoices/:id'],
  ])('%s %s is left alone', (method, path) => {
    expect(paymentGainLossRoute(method, path)).toBeNull();
  });
});

describe('M8-FX payment response interceptor', () => {
  const run = async (req: any, body: any) => {
    const service = {
      postedFor: jest.fn(async (kind: string, id: number) =>
        id === 5 ? { amount: '2.00', currency_code: 'USD' } : null,
      ),
    };
    const interceptor = new FxPaymentResponseInterceptor(service as any);
    const ctx: any = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => req }),
    };
    const out = await lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of(body) }),
    );
    return { out, service };
  };

  it('adds realized_gain_loss, exchange_rate and currency_code to a saved payment', async () => {
    const { out, service } = await run(
      {
        method: 'GET',
        route: { path: '/api/payments-received/:id' },
        params: { id: '5' },
      },
      { id: 5, exchangeRate: 1.12, currencyCode: 'EUR' },
    );
    expect(service.postedFor).toHaveBeenCalledWith('receive', 5);
    expect(out).toMatchObject({
      id: 5,
      realized_gain_loss: { amount: '2.00', currency_code: 'USD' },
      exchange_rate: 1.12,
      currency_code: 'EUR',
    });
  });

  it('create: uses the id of the created payment; null when none posted', async () => {
    const { out } = await run(
      { method: 'POST', route: { path: '/api/bill-payments' }, params: {} },
      { id: 9, exchange_rate: 1, currency_code: 'USD' },
    );
    expect(out).toMatchObject({ realized_gain_loss: null, exchange_rate: 1 });
  });

  it('leaves non-object (pdf/html) responses alone', async () => {
    const { out, service } = await run(
      {
        method: 'GET',
        route: { path: '/api/payments-received/:id' },
        params: { id: '5' },
      },
      undefined,
    );
    expect(out).toBeUndefined();
    expect(service.postedFor).not.toHaveBeenCalled();
  });
});

describe('M8-FX open documents rows', () => {
  it('returns currency_code and the due amount, home equivalent at the doc rate', () => {
    expect(
      openDocumentRow({
        id: 3,
        number: 'INV-3',
        date: '2026-11-01',
        due_date: '2026-12-01',
        total: 100,
        due_amount: 60,
        currency_code: 'EUR',
        exchange_rate: '1.100000000',
      }),
    ).toEqual({
      id: 3,
      number: 'INV-3',
      date: '2026-11-01',
      due_date: '2026-12-01',
      total: '100.00',
      due_amount: '60.00',
      currency_code: 'EUR',
      exchange_rate: '1.100000000',
      due_amount_home: '66.00',
    });
  });
});
