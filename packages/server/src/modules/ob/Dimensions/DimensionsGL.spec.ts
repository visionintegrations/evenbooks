import { InvoiceAccrualGL } from '@/modules/SaleInvoices/ledger/InvoiceAccrualGL';
import { BillGL } from '@/modules/Bills/commands/BillsGL';
import { ExpenseGL } from '@/modules/Expenses/subscribers/ExpenseGL';
import { SaleReceiptGL } from '@/modules/SaleReceipts/ledger/SaleReceiptGL';
import { CreditNoteAccrualGL as CreditNoteGL } from '@/modules/CreditNotes/commands/CreditNoteAccrualGL';
import { VendorCreditAccrualGL as VendorCreditGL } from '@/modules/VendorCredit/commands/VendorCreditAccrualGL';

const CLASS = 1;
const LOCATION = 2;
const NORTH = { categoryId: LOCATION, optionId: 20 };
const EVENTS = { categoryId: CLASS, optionId: 10 };
const RETAIL = { categoryId: CLASS, optionId: 11 };

const lines = () => [
  {
    id: 1,
    itemId: 100,
    sellAccountId: 400,
    costAccountId: 500,
    totalExcludingTax: 300,
    taxAmount: 30,
    taxRateId: 1,
    item: { type: 'service' },
    trackingCategories: [EVENTS, NORTH],
  },
  {
    id: 2,
    itemId: 101,
    sellAccountId: 401,
    costAccountId: 501,
    totalExcludingTax: 200,
    taxAmount: 0,
    item: { type: 'service' },
    // JSON string as some drivers return it.
    trackingCategories: JSON.stringify([RETAIL, NORTH]),
  },
];

const sorted = (tags: any[] = []) =>
  [...tags].sort((a, b) => a.categoryId - b.categoryId);

const balance = (entries: any[]) => {
  const debit = entries.reduce((s, e) => s + (e.debit || 0), 0);
  const credit = entries.reduce((s, e) => s + (e.credit || 0), 0);
  return Math.round((debit - credit) * 1000) / 1000;
};

describe('A2: GL builders copy Class/Location to ledger entries', () => {
  it('invoice: lines and tax carry their tags, A/R carries the shared location', () => {
    const gl = new InvoiceAccrualGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      invoiceDate: '2026-12-01',
      totalLocal: 530,
      discountAmountLocal: 0,
      adjustmentLocal: 0,
      entries: lines(),
    } as any);
    gl.setARAccountId(1);
    gl.setTaxPayableAccountId(2);
    gl.setDiscountAccountId(3);
    gl.setOtherChargesAccountId(4);
    const entries = gl.getInvoiceGLEntries();

    expect(balance(entries)).toBe(0);
    const ar = entries.find((e) => e.accountId === 1);
    expect(ar.trackingCategories).toEqual([NORTH]);
    expect(
      sorted(entries.find((e) => e.accountId === 400).trackingCategories),
    ).toEqual([EVENTS, NORTH]);
    expect(
      sorted(entries.find((e) => e.accountId === 401).trackingCategories),
    ).toEqual([RETAIL, NORTH]);
    expect(
      sorted(entries.find((e) => e.accountId === 2).trackingCategories),
    ).toEqual([EVENTS, NORTH]);
  });

  it('invoice without tags writes no tags', () => {
    const untagged = lines().map((line) => ({
      ...line,
      trackingCategories: null,
    }));
    const gl = new InvoiceAccrualGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      totalLocal: 530,
      discountAmountLocal: 0,
      adjustmentLocal: 0,
      entries: untagged,
    } as any);
    gl.setARAccountId(1);
    gl.getInvoiceGLEntries().forEach((e) =>
      expect(e.trackingCategories).toEqual([]),
    );
  });

  it('bill: item entries carry line tags, A/P carries the shared location', () => {
    const entries = new BillGL(
      {
        id: 1,
        exchangeRate: 1,
        currencyCode: 'USD',
        billDate: '2026-12-01',
        discountType: 'amount',
        discount: 0,
        adjustment: 0,
        entries: lines(),
      } as any,
      [],
      [],
    )
      .setPayableAccountId(1)
      .setTaxPayableAccountId(2)
      .setPurchaseDiscountAccountId(3)
      .setOtherExpensesAccountId(4)
      .getBillLedger()
      .getEntries();

    expect(entries.find((e) => e.accountId === 1).trackingCategories).toEqual([
      NORTH,
    ]);
    expect(
      sorted(entries.find((e) => e.accountId === 500).trackingCategories),
    ).toEqual([EVENTS, NORTH]);
    expect(
      sorted(entries.find((e) => e.accountId === 501).trackingCategories),
    ).toEqual([RETAIL, NORTH]);
  });

  it('expense: categories carry their tags, payment account the shared ones', () => {
    const entries = new ExpenseGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      paymentDate: '2026-12-01',
      localAmount: 1000,
      paymentAccountId: 9,
      categories: [
        {
          expenseAccountId: 600,
          amount: 1000,
          trackingCategories: [EVENTS, NORTH],
        },
      ],
    } as any).getExpenseGLEntries();

    expect(balance(entries)).toBe(0);
    entries.forEach((e) =>
      expect(sorted(e.trackingCategories)).toEqual([EVENTS, NORTH]),
    );
  });

  it('receipt, credit note and vendor credit tag their item entries', () => {
    const receipt = new SaleReceiptGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      total: 500,
      totalLocal: 500,
      discountAmountLocal: 0,
      adjustmentLocal: 0,
      depositAccountId: 9,
      entries: lines(),
    } as any);
    receipt.setDiscountAccountId(3);
    receipt.setOtherChargesAccountId(4);
    const receiptEntries = receipt.getIncomeGLEntries();
    expect(
      sorted(
        receiptEntries.find((e) => e.accountId === 400).trackingCategories,
      ),
    ).toEqual([EVENTS, NORTH]);
    expect(
      receiptEntries.find((e) => e.accountId === 9).trackingCategories,
    ).toEqual([NORTH]);

    const credit = new CreditNoteGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      totalLocal: 500,
      discountAmountLocal: 0,
      adjustmentLocal: 0,
      entries: lines(),
    } as any);
    credit.setARAccountId(1);
    credit.setDiscountAccountId(3);
    credit.setAdjustmentAccountId(4);
    const creditEntries = credit.getCreditNoteGLEntries();
    expect(
      sorted(creditEntries.find((e) => e.accountId === 401).trackingCategories),
    ).toEqual([RETAIL, NORTH]);
    expect(
      creditEntries.find((e) => e.accountId === 1).trackingCategories,
    ).toEqual([NORTH]);

    const vendorCredit = new VendorCreditGL({
      id: 1,
      currencyCode: 'USD',
      exchangeRate: 1,
      totalLocal: 500,
      discountAmountLocal: 0,
      adjustmentLocal: 0,
      entries: lines(),
    } as any);
    vendorCredit.setAPAccountId(1);
    vendorCredit.setPurchaseDiscountAccountId(3);
    vendorCredit.setOtherExpensesAccountId(4);
    const vcEntries = vendorCredit.getVendorCreditGLEntries();
    expect(
      sorted(vcEntries.find((e) => e.accountId === 500).trackingCategories),
    ).toEqual([EVENTS, NORTH]);
    expect(vcEntries.find((e) => e.accountId === 1).trackingCategories).toEqual(
      [NORTH],
    );
  });
});
