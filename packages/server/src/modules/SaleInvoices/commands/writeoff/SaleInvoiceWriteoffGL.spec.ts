import { AccountNormal } from '@/interfaces/Account';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { normalizeLedgerEntries } from '@/modules/ob/Fx/LedgerBalanceGuard';
import { SaleInvoiceWriteoffGL } from './SaleInvoiceWriteoffGL';

const AR_ACCOUNT_ID = 10007;
const BAD_DEBT_ACCOUNT_ID = 1024;

const buildSaleInvoice = (overrides: Record<string, any> = {}) =>
  ({
    id: 1,
    invoiceDate: '2023-01-01',
    writtenoffAt: '2023-01-15',
    currencyCode: 'USD',
    exchangeRate: 1,
    invoiceNo: 'INV-100',
    referenceNo: 'REF-1',
    branchId: 1,
    customerId: 5,
    writtenoffAmount: 1000,
    writtenoffExpenseAccountId: BAD_DEBT_ACCOUNT_ID,
    writtenoffExpenseAccount: { accountNormal: AccountNormal.DEBIT },
    ...overrides,
  }) as any;

const buildLedger = (saleInvoice: any, homeCurrency = 'USD') =>
  new SaleInvoiceWriteoffGL(saleInvoice)
    .setARAccountId(AR_ACCOUNT_ID)
    .setHomeCurrency(homeCurrency)
    .getInvoiceWriteoffLedger();

describe('SaleInvoiceWriteoffGL', () => {
  it('credits the receivable and debits the bad debt expense', () => {
    const entries = buildLedger(buildSaleInvoice()).getEntries();

    const receivableEntry = entries.find(
      (entry) => entry.accountId === AR_ACCOUNT_ID,
    );
    const expenseEntry = entries.find(
      (entry) => entry.accountId === BAD_DEBT_ACCOUNT_ID,
    );

    expect(receivableEntry.credit).toBe(1000);
    expect(receivableEntry.debit).toBe(0);
    expect(receivableEntry.contactId).toBe(5);

    expect(expenseEntry.debit).toBe(1000);
    expect(expenseEntry.credit).toBe(0);
  });

  it('flags every ledger entry as accrual basis', () => {
    const entries = buildLedger(buildSaleInvoice()).getEntries();

    expect(entries).toHaveLength(2);
    expect(
      entries.every((entry) => entry.basis === AccountingBasis.Accrual),
    ).toBe(true);
  });

  it('dates the entries on the write-off date instead of the invoice date', () => {
    const entries = buildLedger(buildSaleInvoice()).getEntries();

    expect(entries.every((entry) => entry.date === '2023-01-15')).toBe(true);
  });

  // Evenbooks P9b follow-up: the home amount is exact, not a float product.
  // 100.00 EUR x 1.234449995 = 123.4449995 -> 123.44 (the float product went
  // through the ledger guard as 123.45).
  describe('foreign currency', () => {
    const foreign = buildSaleInvoice({
      currencyCode: 'EUR',
      exchangeRate: 1.234449995,
      writtenoffAmount: 100,
    });

    it('posts the exact home amount on both lines at a 9-decimal rate', () => {
      const entries = buildLedger(foreign).getEntries();
      expect(entries.map((e) => e.credit + e.debit)).toEqual([123.44, 123.44]);
    });

    it('stays exact and balanced through the ledger balance guard', () => {
      const entries = buildLedger(foreign).getEntries();
      normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
      const debit = entries.reduce((s, e) => s + e.debit, 0);
      const credit = entries.reduce((s, e) => s + e.credit, 0);
      expect(debit).toBe(123.44);
      expect(credit).toBe(123.44);
    });

    it('leaves a 3-decimal home currency to the guard (rounded per entry to 3 dp)', () => {
      const entries = buildLedger(foreign, 'KWD').getEntries();
      normalizeLedgerEntries(entries, { homeCurrency: 'KWD' });
      expect(entries.map((e) => e.credit + e.debit)).toEqual([
        123.445, 123.445,
      ]);
    });
  });
});
