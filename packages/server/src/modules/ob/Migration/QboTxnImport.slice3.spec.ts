import { SaleReceiptApplication } from '@/modules/SaleReceipts/SaleReceiptApplication.service';
import { CreditNoteApplication } from '@/modules/CreditNotes/CreditNoteApplication.service';
import { PaymentReceivesApplication } from '@/modules/PaymentReceived/PaymentReceived.application';
import { BillPaymentsApplication } from '@/modules/BillPayments/BillPaymentsApplication.service';
import { VendorCreditsApplicationService } from '@/modules/VendorCredit/VendorCreditsApplication.service';
import { AutoIncrementManualJournal } from '@/modules/ManualJournals/commands/AutoIncrementManualJournal.service';
import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import { CreditNoteApplyToInvoices } from '@/modules/CreditNotesApplyInvoice/commands/CreditNoteApplyToInvoices.service';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { FxRequestCheckService } from '../Fx/FxRequestCheck.service';
import { ExchangeRateResolver } from '../Fx/ExchangeRateResolver.service';
import { QboTxnImportService } from './QboTxnImport.service';
import { TxnIndex, importJournalNumber } from './qbo/QboTxnPlanner';

/** Evenbooks G38 slice 3: engine bodies and credit applications (design m8-g38-import.md, "Slice 3"). */

const csv = (lines: string[]) => Buffer.from(lines.join('\n'));

const index = (over: Partial<TxnIndex> = {}): TxnIndex => ({
  links: new Map(),
  accounts: [
    { id: 1, name: 'Checking', fullName: 'Checking', accountType: 'bank' },
    {
      id: 2,
      name: 'Office Supplies',
      fullName: 'Office Supplies',
      accountType: 'expense',
    },
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
  ],
  vendors: [
    { id: 60, displayName: 'Paper Supply Co', fullName: 'Paper Supply Co' },
  ],
  items: [
    { id: 70, name: 'Consulting', sellable: true },
    { id: 72, name: 'Paper', sellable: false, purchasable: true },
  ],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  ...over,
});

function make(
  idx: TxnIndex,
  existing = new Map<string, number>(),
  applied = new Map<number, number>(),
) {
  const engines = new Map<any, any>([
    // Slice 4: the FX check / rate lookup the import resolves; home currency here (rate 1).
    [
      FxRequestCheckService,
      {
        apply: jest.fn(async (_rule, body) => {
          body.exchangeRate = body.exchangeRate ?? 1;
        }),
      },
    ],
    [
      ExchangeRateResolver,
      {
        baseCurrency: jest.fn(async () => 'USD'),
        resolveDetail: jest.fn(async () => ({
          rate: '1.000000000',
          rateDate: null,
        })),
      },
    ],
    [
      AutoIncrementManualJournal,
      { getNextJournalNumber: jest.fn(async () => 'J-00007') },
    ],
    [
      ManualJournalsApplication,
      { createManualJournal: jest.fn(async () => ({ id: 11 })) },
    ],
    [
      SaleReceiptApplication,
      { createSaleReceipt: jest.fn(async () => ({ id: 14 })) },
    ],
    [
      CreditNoteApplication,
      {
        createCreditNote: jest.fn(async () => ({ id: 15 })),
        editCreditNote: jest.fn(),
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
    [CreditNoteApplyToInvoices, { applyCreditNoteToInvoices: jest.fn() }],
    [ApplyVendorCreditToBillsService, { applyVendorCreditToBills: jest.fn() }],
  ]);
  const moduleRef = { get: jest.fn((type) => engines.get(type)) };
  const externalIds = {
    upsert: jest.fn(async (key, ops) => {
      const linked = existing.get(key.externalId);
      if (linked !== undefined) {
        await ops.edit(linked);
        return { ...key, id: linked, created: false };
      }
      return { ...key, id: await ops.create(), created: true };
    }),
  };
  const svc = new QboTxnImportService(
    (() => ({})) as any,
    externalIds as any,
    {} as any,
    moduleRef as any,
  );
  jest.spyOn(svc, 'buildIndex').mockResolvedValue(idx);
  const journalNumberTaken = jest
    .spyOn(svc, 'journalNumberTaken')
    .mockResolvedValue(false);
  jest.spyOn(svc, 'creditApplied').mockResolvedValue(applied);
  return { svc, engines, journalNumberTaken };
}

const openDoc = (
  id: number,
  number: string,
  contactId: number,
  dueCents: number,
) => ({
  id,
  number,
  contactId,
  dueCents,
  payable: true,
});

describe('QboTxnImportService slice 3', () => {
  it('sends the payment total as its amount and only applied lines as entries', async () => {
    const { svc, engines } = make(
      index({ openDocs: [openDoc(900, 'INV-1', 50, 10000)] }),
    );
    const out = await svc.commit(
      'payments-received',
      csv([
        'Payment no,Date,Customer,Deposit to,Invoice no,Amount',
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.00',
        'P-1,2025-04-01,Lakeside Cafe,Checking,,30.00',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const dto = engines.get(PaymentReceivesApplication).createPaymentReceived
      .mock.calls[0][0];
    expect(dto.amount).toBe(130);
    expect(dto.entries).toEqual([
      expect.objectContaining({ invoiceId: 900, paymentAmount: 100 }),
    ]);
  });

  it('posts a bill payment with no bill as a vendor prepayment (amount, no entries)', async () => {
    const { svc, engines } = make(index());
    await svc.commit(
      'bill-payments',
      csv([
        'Check no,Date,Vendor,Payment account,Amount',
        'C-1,2025-05-01,Paper Supply Co,Checking,25.00',
      ]),
      {},
    );
    const dto = engines.get(BillPaymentsApplication).createBillPayment.mock
      .calls[0][0];
    expect(dto.amount).toBe(25);
    expect(dto.entries).toEqual([]);
  });

  it('sends a transaction discount as an amount', async () => {
    const { svc, engines } = make(index());
    await svc.commit(
      'sales-receipts',
      csv([
        'Sales receipt no,Customer,Date,Deposit to,Product/Service,Qty,Rate,Discount %',
        'SR-1,Lakeside Cafe,2025-02-02,Checking,Consulting,2,25.00,10',
      ]),
      {},
    );
    const dto = engines.get(SaleReceiptApplication).createSaleReceipt.mock
      .calls[0][0];
    expect(dto).toMatchObject({ discount: 5, discountType: 'amount' });
  });

  it('applies a new credit memo to the invoices the file names, one per call', async () => {
    const { svc, engines } = make(
      index({
        openDocs: [
          openDoc(900, 'INV-1', 50, 3000),
          openDoc(901, 'INV-2', 50, 5000),
        ],
      }),
    );
    const out = await svc.commit(
      'credit-memos',
      csv([
        'Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied',
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,20.00',
        'CM-1,Lakeside Cafe,2025-02-03,,,INV-2,10.00',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const apply = engines.get(
      CreditNoteApplyToInvoices,
    ).applyCreditNoteToInvoices;
    expect(apply.mock.calls).toEqual([
      [15, { entries: [{ invoiceId: 900, amount: 20 }] }],
      [15, { entries: [{ invoiceId: 901, amount: 10 }] }],
    ]);
  });

  it('applies nothing again on a re-import, and reports an application that fails', async () => {
    const idx = index({
      openDocs: [openDoc(800, '1001', 60, 5000)],
      links: new Map([['VC-1', 18]]),
      appliedByLinked: new Map([[18, new Map([[800, 1200]])]]),
    });
    const lines = csv([
      'Vendor credit no,Vendor,Date,Product/Service,Amount,Apply to bill,Amount applied',
      'VC-1,Paper Supply Co,2025-06-01,Paper,12.00,1001,12.00',
    ]);
    const again = make(idx, new Map([['VC-1', 18]]), new Map([[800, 1200]]));
    (
      again.engines.get(VendorCreditsApplicationService) as any
    ).editVendorCredit = jest.fn();
    await again.svc.commit('vendor-credits', lines, {});
    expect(
      again.engines.get(ApplyVendorCreditToBillsService)
        .applyVendorCreditToBills,
    ).not.toHaveBeenCalled();

    const fresh = make(index({ openDocs: [openDoc(800, '1001', 60, 5000)] }));
    fresh.engines
      .get(ApplyVendorCreditToBillsService)
      .applyVendorCreditToBills.mockRejectedValue(new Error('bill is closed'));
    const out = await fresh.svc.commit('vendor-credits', lines, {});
    // Slice 4 (a): counted as posted plus applyFailed (not failed), with how far it got.
    expect(out).toMatchObject({ created: 1, failed: 0, applyFailed: 1 });
    expect(out.rows[0]).toMatchObject({
      id: 18,
      error: {
        code: 'CREDIT_APPLY_FAILED',
        message:
          'The credit was imported but applied 0 of 1; row 2: bill is closed',
        details: { applied: 0, total: 1, failed_row: 2 },
      },
    });
  });

  it('fails a journal whose IMP- fallback number is already taken (follow-up a)', async () => {
    const { svc, engines, journalNumberTaken } = make(index());
    journalNumberTaken.mockResolvedValue(true);
    const out = await svc.commit(
      'journal-entries',
      csv([
        'Date,Account,Debit,Credit',
        '2025-01-15,Office Supplies,10.00,',
        '2025-01-15,Checking,,10.00',
      ]),
      {},
    );
    expect(out.failed).toBe(1);
    expect(out.rows[0].error.code).toBe('DOCUMENT_NUMBER_EXISTS');
    expect(out.rows[0].error.message).toContain(
      importJournalNumber(out.rows[0].key),
    );
    expect(
      engines.get(ManualJournalsApplication).createManualJournal,
    ).not.toHaveBeenCalled();
  });
});
