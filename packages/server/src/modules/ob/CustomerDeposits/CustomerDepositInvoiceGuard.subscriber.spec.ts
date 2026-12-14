import { CustomerDepositInvoiceGuardSubscriber } from './CustomerDepositInvoiceGuard.subscriber';
import { CustomerDepositError } from './CustomerDeposits.utils';

/** Allocation model proxy: `first()` resolves to the given live application (or none). */
const proxy = (live: any) => () =>
  ({
    query: () => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        first: () => Promise.resolve(live),
      };
      return q;
    },
  }) as any;

const missingTable = () => () =>
  ({
    query: () => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        first: () =>
          Promise.reject({
            code: 'ER_NO_SUCH_TABLE',
            message: "Table 'x.ob_customer_deposit_allocations' doesn't exist",
          }),
      };
      return q;
    },
  }) as any;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const invoice = { id: 9, customerId: 5, currencyCode: 'USD' } as any;

describe('B1 CustomerDepositInvoiceGuardSubscriber', () => {
  it('blocks deleting an invoice with a live deposit application', async () => {
    const s = new CustomerDepositInvoiceGuardSubscriber(proxy({ id: 1 }));
    expect(
      await codeOf(
        s.guardInvoiceDeleting({
          oldSaleInvoice: invoice,
          saleInvoiceId: 9,
          trx: null,
        }),
      ),
    ).toBe(CustomerDepositError.INVOICE_HAS_CUSTOMER_DEPOSITS);
  });

  it('allows deleting an invoice without applications', async () => {
    const s = new CustomerDepositInvoiceGuardSubscriber(proxy(undefined));
    expect(
      await codeOf(
        s.guardInvoiceDeleting({
          oldSaleInvoice: invoice,
          saleInvoiceId: 9,
          trx: null,
        }),
      ),
    ).toBeNull();
  });

  it('blocks changing the customer or currency while applied', async () => {
    const s = new CustomerDepositInvoiceGuardSubscriber(proxy({ id: 1 }));
    const edit = (dto: any) =>
      codeOf(
        s.guardInvoiceEditing({
          oldSaleInvoice: invoice,
          saleInvoiceDTO: dto,
          trx: null,
        }),
      );
    expect(await edit({ customerId: 6 })).toBe(
      CustomerDepositError.INVOICE_HAS_CUSTOMER_DEPOSITS,
    );
    expect(await edit({ customerId: 5, currencyCode: 'EUR' })).toBe(
      CustomerDepositError.INVOICE_HAS_CUSTOMER_DEPOSITS,
    );
    // Other edits are fine (the engine itself rejects a total below the paid amount).
    expect(await edit({ customerId: 5 })).toBeNull();
  });

  it('is a no-op on tenants without the B1 tables', async () => {
    const s = new CustomerDepositInvoiceGuardSubscriber(missingTable());
    expect(
      await codeOf(
        s.guardInvoiceDeleting({
          oldSaleInvoice: invoice,
          saleInvoiceId: 9,
          trx: null,
        }),
      ),
    ).toBeNull();
  });
});
