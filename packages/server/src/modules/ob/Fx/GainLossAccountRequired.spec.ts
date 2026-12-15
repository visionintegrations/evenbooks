import { PaymentReceivedGLEntries } from '@/modules/PaymentReceived/commands/PaymentReceivedGLEntries';
import { BillPaymentGLEntries } from '@/modules/BillPayments/commands/BillPaymentGLEntries';
import {
  EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING,
  requireGainLossAccountId,
} from './fx-gain-loss-account';

/**
 * Evenbooks M8-FX: the Exchange Gain or Loss account is looked up in the
 * posting transaction, and a foreign payment fails early and clearly when it
 * is missing.
 */
const accountRepository = {
  findOrCreateAccountReceivable: async () => ({ id: 10 }),
  findOrCreateAccountsPayable: async () => ({ id: 11 }),
  findOrCreateTaxPayable: async () => ({ id: 20 }),
  findOrCreateDiscountAccount: async () => ({ id: 21 }),
  findOrCreateOtherChargesAccount: async () => ({ id: 22 }),
  findOrCreatePurchaseDiscountAccount: async () => ({ id: 23 }),
  findOrCreateOtherExpensesAccount: async () => ({ id: 24 }),
};

/** A knex/trx stand-in: accounts lookup returns `account`, and records which handle was used. */
const handle = (
  account: { id: number } | undefined,
  used: string[],
  name: string,
) =>
  ((table: string) => {
    used.push(`${name}:${table}`);
    return { where: () => ({ first: async () => account }) };
  }) as any;

const foreignPayment = {
  id: 1,
  amount: 100,
  exchangeRate: 1.2,
  currencyCode: 'EUR',
  paymentDate: '2026-01-10',
  depositAccountId: 100,
  customerId: 5,
  vendorId: 6,
  paymentAccountId: 100,
  entries: [],
} as any;

describe('Exchange Gain or Loss account (cash-basis leg)', () => {
  it('a foreign customer payment fails early when the account is missing', async () => {
    const service = new PaymentReceivedGLEntries(
      {} as any,
      accountRepository as any,
      {} as any,
      {} as any,
      (() => ({ knex: () => handle(undefined, [], 'model') })) as any,
    );
    await expect(
      service.getPaymentReceiveCashLedger(
        foreignPayment,
        handle(undefined, [], 'trx'),
      ),
    ).rejects.toMatchObject({ errorType: EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING });
  });

  it('the customer-payment lookup runs in the posting transaction', async () => {
    const used: string[] = [];
    const service = new PaymentReceivedGLEntries(
      {} as any,
      accountRepository as any,
      {} as any,
      {} as any,
      (() => ({ knex: () => handle({ id: 900 }, used, 'model') })) as any,
    );
    await service.getPaymentReceiveCashLedger(
      foreignPayment,
      handle({ id: 900 }, used, 'trx'),
    );
    expect(used).toEqual(['trx:accounts']);
  });

  it('a foreign vendor payment fails early when the account is missing', async () => {
    const accountModel = () => ({
      query: () => ({ modify: () => ({ first: async () => undefined }) }),
    });
    const service = new BillPaymentGLEntries(
      {} as any,
      accountRepository as any,
      {} as any,
      {} as any,
      accountModel as any,
    );
    await expect(
      service.getBillPaymentGLedger(foreignPayment, 'USD'),
    ).rejects.toMatchObject({ errorType: EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING });
  });

  it('a home-currency payment does not need the account', () => {
    expect(requireGainLossAccountId(undefined, false)).toBeUndefined();
    expect(requireGainLossAccountId({ id: 4 }, true)).toBe(4);
  });
});
