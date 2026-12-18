import { PaymentReceivesApplication } from '@/modules/PaymentReceived/PaymentReceived.application';
import { BillPaymentsApplication } from '@/modules/BillPayments/BillPaymentsApplication.service';
import { VendorCreditsApplicationService } from '@/modules/VendorCredit/VendorCreditsApplication.service';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { ServiceError } from '@/modules/Items/ServiceError';
import { FxRequestCheckService } from '../Fx/FxRequestCheck.service';
import { ExchangeRateResolver } from '../Fx/ExchangeRateResolver.service';
import { QboTxnImportService } from './QboTxnImport.service';
import { TxnIndex } from './qbo/QboTxnPlanner';

/** Evenbooks G38 slice 4: FX payments through the FX module's check, vendor credit discounts, partial applies. */

const csv = (lines: string[]) => Buffer.from(lines.join('\n'));

const index = (over: Partial<TxnIndex> = {}): TxnIndex => ({
  links: new Map(),
  accounts: [
    { id: 1, name: 'Checking', fullName: 'Checking', accountType: 'bank' },
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
    { id: 52, displayName: 'Rhine Traders', fullName: 'Rhine Traders' },
  ],
  vendors: [{ id: 62, displayName: 'Delft Parts', fullName: 'Delft Parts' }],
  items: [{ id: 72, name: 'Paper', sellable: false, purchasable: true }],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  baseCurrency: 'USD',
  contactCurrencies: new Map([
    [52, 'EUR'],
    [62, 'EUR'],
  ]),
  accountCurrencies: new Map(),
  openDocs: [
    {
      id: 900,
      number: 'INV-E1',
      contactId: 52,
      dueCents: 10000,
      payable: true,
    },
    { id: 800, number: 'B-1', contactId: 62, dueCents: 5000, payable: true },
    { id: 801, number: 'B-2', contactId: 62, dueCents: 5000, payable: true },
  ],
  ...over,
});

/** A fake of the FX request check: file rate kept, else the stored rate 1.10, mismatches by contact. */
const fxCheck = () => ({
  apply: jest.fn(async (_rule, body) => {
    if (body.exchangeRate === undefined) body.exchangeRate = 1.1;
  }),
});

function make(idx: TxnIndex, gainLossAccount = true) {
  const fx = fxCheck();
  const engines = new Map<any, any>([
    [FxRequestCheckService, fx],
    [
      ExchangeRateResolver,
      {
        baseCurrency: jest.fn(async () => 'USD'),
        resolveDetail: jest.fn(async () => ({
          rate: '1.100000000',
          rateDate: '2030-01-01',
        })),
      },
    ],
    [
      PaymentReceivesApplication,
      { createPaymentReceived: jest.fn(async () => ({ id: 16 })) },
    ],
    [
      BillPaymentsApplication,
      { createBillPayment: jest.fn(async () => ({ id: 17 })) },
    ],
    [
      VendorCreditsApplicationService,
      { createVendorCredit: jest.fn(async () => ({ id: 18 })) },
    ],
    [ApplyVendorCreditToBillsService, { applyVendorCreditToBills: jest.fn() }],
  ]);
  const moduleRef = { get: jest.fn((type) => engines.get(type)) };
  const externalIds = {
    upsert: jest.fn(async (key, ops) => ({
      ...key,
      id: await ops.create(),
      created: true,
    })),
  };
  // findGainLossAccount: knex('accounts').where('slug', ...).first('id').
  const knex = () => ({
    where: () => ({
      first: async () => (gainLossAccount ? { id: 99 } : undefined),
    }),
  });
  const svc = new QboTxnImportService(
    (() => knex) as any,
    externalIds as any,
    {} as any,
    moduleRef as any,
  );
  jest.spyOn(svc, 'buildIndex').mockResolvedValue(idx);
  jest.spyOn(svc, 'creditApplied').mockResolvedValue(new Map());
  return { svc, engines, fx };
}

const PAY_HEAD =
  'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Exchange rate';

describe('QboTxnImportService slice 4', () => {
  it('runs each payment body through the FX check and sends the file rate explicitly', async () => {
    const { svc, engines, fx } = make(index());
    const out = await svc.commit(
      'payments-received',
      csv([
        PAY_HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,1.20',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const [rule, body] = fx.apply.mock.calls[0];
    expect(rule).toMatchObject({ kind: 'document', contactKey: 'customerId' });
    expect(body.exchangeRate).toBe('1.20');
    const dto = engines.get(PaymentReceivesApplication).createPaymentReceived
      .mock.calls[0][0];
    expect(dto).toMatchObject({ amount: 100, exchangeRate: 1.2 });
  });

  it('previews the resolved rate, its date and the indicative home total', async () => {
    const { svc } = make(index());
    const out = await svc.dryRun(
      'payments-received',
      csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,']),
      {},
    );
    expect(out.rows[0].errors).toEqual([]);
    expect(out.rows[0].data).toMatchObject({
      currencyCode: 'EUR',
      exchangeRate: '1.100000000',
      rateSource: 'resolved',
      rateDate: '2030-01-01',
      homeTotalCents: 11000,
    });
  });

  it('sends rate 1 for a home-currency payment (never the DTO default)', async () => {
    const { svc, engines, fx } = make(
      index({
        openDocs: [
          {
            id: 901,
            number: 'INV-1',
            contactId: 50,
            dueCents: 5000,
            payable: true,
          },
        ],
      }),
    );
    fx.apply.mockImplementation(async (_rule, body) => {
      body.exchangeRate = 1;
    });
    await svc.commit(
      'payments-received',
      csv([PAY_HEAD, 'P-1,2030-01-20,Lakeside Cafe,Checking,INV-1,10.00,']),
      {},
    );
    expect(
      engines.get(PaymentReceivesApplication).createPaymentReceived.mock
        .calls[0][0],
    ).toMatchObject({ exchangeRate: 1 });
  });

  it("reports the FX check's refusal on the row, with CURRENCY_MISMATCH details", async () => {
    const { svc, engines, fx } = make(index());
    fx.apply.mockRejectedValueOnce(
      new ServiceError(
        'CURRENCY_MISMATCH',
        'The account must be in USD or EUR, not GBP.',
        {
          field: 'deposit_account_id',
          accountId: 1,
          currencyCode: 'GBP',
          allowed: ['USD', 'EUR'],
        },
      ),
    );
    fx.apply.mockRejectedValueOnce(
      new ServiceError(
        'EXCHANGE_RATE_REQUIRED',
        'No EUR rate on or before 2029-12-31.',
      ),
    );
    const out = await svc.dryRun(
      'payments-received',
      csv([
        PAY_HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,',
        'P-2,2029-12-31,Rhine Traders,Checking,INV-E1,10.00,',
      ]),
      {},
    );
    expect(out.rows[0]).toMatchObject({
      action: null,
      errors: [
        {
          code: 'CURRENCY_MISMATCH',
          field: 'depositAccount',
          details: {
            field: 'deposit_account_id',
            currency_code: 'GBP',
            allowed: ['USD', 'EUR'],
          },
        },
      ],
    });
    expect(out.rows[1].errors.map((e) => e.code)).toEqual([
      'EXCHANGE_RATE_REQUIRED',
    ]);
    await expect(
      svc.commit(
        'payments-received',
        csv([PAY_HEAD, 'P-3,2029-12-30,Rhine Traders,Checking,INV-E1,10.00,']),
        {},
      ),
    ).resolves.toMatchObject({ created: 1 });
    expect(
      engines.get(PaymentReceivesApplication).createPaymentReceived,
    ).toHaveBeenCalledTimes(1);
  });

  it('commits a file rate below 1e-6 at exactly that rate (never falls back to 1)', async () => {
    const { svc, engines, fx } = make(index());
    // The real check writes the rate back as a JS number: String(5e-7) is '5e-7'.
    fx.apply.mockImplementation(async (_rule, body) => {
      body.exchangeRate = Number(body.exchangeRate);
    });
    const out = await svc.commit(
      'payments-received',
      csv([
        PAY_HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,0.0000005',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const dto = engines.get(PaymentReceivesApplication).createPaymentReceived
      .mock.calls[0][0];
    expect(dto.exchangeRate).toBe(0.0000005);
    const preview = await svc.dryRun(
      'payments-received',
      csv([
        PAY_HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,0.0000005',
      ]),
      {},
    );
    expect(preview.rows[0].data).toMatchObject({
      exchangeRate: '0.000000500',
      rateSource: 'file',
    });
  });

  it('reads a resolved rate below 1e-6 written back as a number', async () => {
    const { svc, fx } = make(index());
    fx.apply.mockImplementation(async (_rule, body) => {
      body.exchangeRate = 0.0000005;
    });
    const out = await svc.dryRun(
      'payments-received',
      csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,']),
      {},
    );
    expect(out.rows[0].errors).toEqual([]);
    expect(out.rows[0].data).toMatchObject({ exchangeRate: '0.000000500' });
  });

  it('fails a foreign payment with EXCHANGE_RATE_REQUIRED when the check leaves no rate', async () => {
    const { svc, engines, fx } = make(index());
    fx.apply.mockImplementation(async () => undefined);
    await expect(
      svc.commit(
        'payments-received',
        csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,']),
        {},
      ),
    ).rejects.toMatchObject({ errorType: 'IMPORT_VALIDATION_FAILED' });
    const preview = await svc.dryRun(
      'payments-received',
      csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,']),
      {},
    );
    expect(preview.rows[0].errors.map((e) => e.code)).toEqual([
      'EXCHANGE_RATE_REQUIRED',
    ]);
    expect(
      engines.get(PaymentReceivesApplication).createPaymentReceived,
    ).not.toHaveBeenCalled();
  });

  it('rethrows a non-FX error from the check instead of calling it a bad rate', async () => {
    const { svc, fx } = make(index());
    fx.apply.mockRejectedValueOnce(new Error('connection lost'));
    await expect(
      svc.dryRun(
        'payments-received',
        csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,']),
        {},
      ),
    ).rejects.toThrow('connection lost');
  });

  it('maps an entries CURRENCY_MISMATCH to the invoice column', async () => {
    const { svc, fx } = make(index());
    fx.apply.mockRejectedValueOnce(
      new ServiceError('CURRENCY_MISMATCH', 'Only EUR documents.', {
        field: 'entries',
        currencyCode: 'USD',
        allowed: ['EUR'],
      }),
    );
    const out = await svc.dryRun(
      'payments-received',
      csv([PAY_HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,']),
      {},
    );
    expect(out.rows[0].errors[0]).toMatchObject({
      code: 'CURRENCY_MISMATCH',
      field: 'doc',
    });
  });

  it('refuses a foreign payment when the Exchange Gain or Loss account is missing', async () => {
    const { svc } = make(index(), false);
    const out = await svc.dryRun(
      'bill-payments',
      csv([
        'Check no,Date,Vendor,Payment account,Bill no,Amount',
        'C-1,2030-02-15,Delft Parts,Checking,B-1,50.00',
      ]),
      {},
    );
    expect(out.rows[0].errors.map((e) => e.code)).toEqual([
      'EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING',
    ]);
  });

  it('sends a vendor credit discount as an amount', async () => {
    const { svc, engines } = make(
      index({ contactCurrencies: new Map(), openDocs: [] }),
    );
    await svc.commit(
      'vendor-credits',
      csv([
        'Vendor credit no,Vendor,Date,Product/Service,Amount,Discount amount',
        'VC-1,Delft Parts,2030-01-05,Paper,50.00,5.00',
      ]),
      {},
    );
    expect(
      engines.get(VendorCreditsApplicationService).createVendorCredit.mock
        .calls[0][0],
    ).toMatchObject({ discount: 5, discountType: 'amount' });
  });

  it('reports a partial application count when a later application fails', async () => {
    const { svc, engines } = make(index({ contactCurrencies: new Map() }));
    engines
      .get(ApplyVendorCreditToBillsService)
      .applyVendorCreditToBills.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('bill is closed'));
    const out = await svc.commit(
      'vendor-credits',
      csv([
        'Vendor credit no,Vendor,Date,Product/Service,Amount,Apply to bill,Amount applied',
        'VC-1,Delft Parts,2030-01-05,Paper,30.00,B-1,10.00',
        'VC-1,,,,,B-2,10.00',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0, applyFailed: 1 });
    expect(out.rows[0].error).toEqual({
      code: 'CREDIT_APPLY_FAILED',
      message:
        'The credit was imported but applied 1 of 2 (row 2); row 3: bill is closed',
      details: { applied: 1, total: 2, failed_row: 3 },
    });
  });
});
