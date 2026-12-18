import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import { ExpensesApplication } from '@/modules/Expenses/ExpensesApplication.service';
import { SaleReceiptApplication } from '@/modules/SaleReceipts/SaleReceiptApplication.service';
import { CreditNoteApplication } from '@/modules/CreditNotes/CreditNoteApplication.service';
import { SaleEstimatesApplication } from '@/modules/SaleEstimates/SaleEstimates.application';
import { PaymentReceivesApplication } from '@/modules/PaymentReceived/PaymentReceived.application';
import { BillPaymentsApplication } from '@/modules/BillPayments/BillPaymentsApplication.service';
import { VendorCreditsApplicationService } from '@/modules/VendorCredit/VendorCreditsApplication.service';
import { AutoIncrementManualJournal } from '@/modules/ManualJournals/commands/AutoIncrementManualJournal.service';
import { FxRequestCheckService } from '../Fx/FxRequestCheck.service';
import { ExchangeRateResolver } from '../Fx/ExchangeRateResolver.service';
import { QboTxnImportService, dueCentsOf } from './QboTxnImport.service';
import { importJournalNumber } from './qbo/QboTxnPlanner';
import { TxnIndex } from './qbo/QboTxnPlanner';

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
    { id: 3, name: 'Sales', fullName: 'Sales', accountType: 'income' },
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

function make(idx: TxnIndex, existing = new Map<string, number>()) {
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
      {
        createManualJournal: jest.fn(async () => ({ id: 11 })),
        editManualJournal: jest.fn(),
      },
    ],
    [
      ExpensesApplication,
      {
        createExpense: jest.fn(async () => ({ id: 12 })),
        editExpense: jest.fn(),
      },
    ],
    [
      SaleEstimatesApplication,
      {
        createSaleEstimate: jest.fn(async () => ({ id: 13 })),
        editSaleEstimate: jest.fn(),
      },
    ],
    [
      SaleReceiptApplication,
      {
        createSaleReceipt: jest.fn(async () => ({ id: 14 })),
        editSaleReceipt: jest.fn(),
      },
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
      {
        createPaymentReceived: jest.fn(async () => ({ id: 16 })),
        editPaymentReceive: jest.fn(),
      },
    ],
    [
      BillPaymentsApplication,
      {
        createBillPayment: jest.fn(async () => ({ id: 17 })),
        editBillPayment: jest.fn(),
      },
    ],
    [
      VendorCreditsApplicationService,
      {
        createVendorCredit: jest.fn(async () => ({ id: 18 })),
        editVendorCredit: jest.fn(),
      },
    ],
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
  return { svc, externalIds, engines, journalNumberTaken };
}

const JOURNAL = csv([
  'Journal no,Date,Account,Debits,Credits,Description',
  'JE-1,01/15/2025,Office Supplies,120.50,,Paper',
  'JE-1,01/15/2025,Checking,,120.50,',
]);

describe('QboTxnImportService', () => {
  it('dry run plans transactions without writing', async () => {
    const { svc, externalIds } = make(index());
    const out = await svc.dryRun('journal-entries', JOURNAL, {});
    expect(out).toMatchObject({
      totalRows: 1,
      validRows: 1,
      errorRows: 0,
      source: 'qbo-csv',
    });
    expect(out.rows[0]).toMatchObject({
      key: 'JE-1',
      action: 'create',
      rows: [2, 3],
    });
    expect(out.columns).toMatchObject({ num: 'Journal no', debit: 'Debits' });
    expect(externalIds.upsert).not.toHaveBeenCalled();
  });

  it('refuses a file missing a required column', async () => {
    const { svc } = make(index());
    await expect(
      svc.dryRun(
        'journal-entries',
        csv(['Date,Debit,Credit', '2025-01-01,1,']),
        {},
      ),
    ).rejects.toMatchObject({ errorType: 'IMPORT_COLUMNS_MISSING' });
  });

  it('posts a balanced, published journal through the engine and edits it on a re-run', async () => {
    const first = make(index());
    const out = await first.svc.commit('journal-entries', JOURNAL, {});
    expect(out).toMatchObject({ created: 1, updated: 0, failed: 0 });
    const app = first.engines.get(ManualJournalsApplication);
    const dto = app.createManualJournal.mock.calls[0][0];
    expect(dto).toMatchObject({ journalNumber: 'JE-1', publish: true });
    expect(
      dto.entries.map((e) => [e.accountId, e.debit, e.credit, e.note]),
    ).toEqual([
      [2, 120.5, 0, 'Paper'],
      [1, 0, 120.5, undefined],
    ]);
    expect(first.externalIds.upsert.mock.calls[0][0]).toEqual({
      entityType: 'manual_journal',
      source: 'qbo-csv',
      externalId: 'JE-1',
    });

    const again = make(
      index({ links: new Map([['JE-1', 11]]) }),
      new Map([['JE-1', 11]]),
    );
    const out2 = await again.svc.commit('journal-entries', JOURNAL, {});
    expect(out2).toMatchObject({ created: 0, updated: 1 });
    expect(
      again.engines.get(ManualJournalsApplication).editManualJournal,
    ).toHaveBeenCalledWith(
      11,
      expect.objectContaining({ journalNumber: 'JE-1' }),
    );
  });

  it('commit writes nothing when a transaction has errors, unless skip_invalid', async () => {
    const file = csv([
      'Journal no,Date,Account,Debits,Credits',
      'JE-1,2025-01-15,Office Supplies,1.00,',
      'JE-1,2025-01-15,Checking,,1.00',
      'JE-2,2025-01-15,Office Supplies,1.00,',
      'JE-2,2025-01-15,Checking,,0.99',
    ]);
    const { svc, externalIds } = make(index());
    await expect(svc.commit('journal-entries', file, {})).rejects.toMatchObject(
      {
        errorType: 'IMPORT_VALIDATION_FAILED',
      },
    );
    expect(externalIds.upsert).not.toHaveBeenCalled();
    const out = await svc.commit('journal-entries', file, {
      skipInvalid: true,
    });
    expect(out).toMatchObject({ created: 1, skipped: 1 });
  });

  it('maps expenses, sales receipts, estimates and credit memos to engine DTOs', async () => {
    const { svc, engines } = make(index());
    await svc.commit(
      'expenses',
      csv([
        'Ref no,Date,Payment account,Payee,Expense account,Amount,Memo',
        'EXP-1,2025-01-20,Checking,Paper Supply Co,Office Supplies,75.25,Toner',
      ]),
      {},
    );
    expect(
      engines.get(ExpensesApplication).createExpense.mock.calls[0][0],
    ).toMatchObject({
      referenceNo: 'EXP-1',
      paymentAccountId: 1,
      payeeId: 60,
      publish: true,
      description: 'Toner',
      categories: [{ index: 1, expenseAccountId: 2, amount: 75.25 }],
    });

    const sales = [
      'Num,Customer,Date,Deposit to,Product/Service,Qty,Rate',
      'S-1,Lakeside Cafe,2025-02-01,Checking,Consulting,1.5,40.00',
    ];
    await svc.commit('sales-receipts', csv(sales), {});
    expect(
      engines.get(SaleReceiptApplication).createSaleReceipt.mock.calls[0][0],
    ).toMatchObject({
      receiptNumber: 'S-1',
      depositAccountId: 1,
      closed: true,
      entries: [{ index: 1, itemId: 70, quantity: 1.5, rate: 40 }],
    });
    await svc.commit('estimates', csv(sales), {});
    expect(
      engines.get(SaleEstimatesApplication).createSaleEstimate.mock.calls[0][0],
    ).toMatchObject({
      estimateNumber: 'S-1',
      expirationDate: '2025-02-01',
      delivered: true,
    });
    await svc.commit('credit-memos', csv(sales), {});
    expect(
      engines.get(CreditNoteApplication).createCreditNote.mock.calls[0][0],
    ).toMatchObject({
      creditNoteNumber: 'S-1',
      open: true,
      entries: [{ itemId: 70, quantity: 1.5, rate: 40 }],
    });
  });

  it('reports an engine failure per transaction and continues', async () => {
    const { svc, engines } = make(index());
    engines
      .get(ManualJournalsApplication)
      .createManualJournal.mockRejectedValueOnce(
        Object.assign(new Error('closed period'), {
          errorType: 'TRANSACTIONS_DATE_LOCKED',
        }),
      );
    const out = await svc.commit('journal-entries', JOURNAL, {});
    expect(out).toMatchObject({ created: 0, failed: 1 });
    expect(out.rows[0].error).toEqual({
      code: 'TRANSACTIONS_DATE_LOCKED',
      message: 'closed period',
    });
  });
});

describe('QboTxnImportService (G38 slice 2)', () => {
  const openDocs = [
    { id: 900, number: 'INV-1', contactId: 50, dueCents: 10000, payable: true },
    { id: 800, number: 'B-1', contactId: 60, dueCents: 6000, payable: true },
  ];

  it('posts payments received and bill payments applied to the named invoice or bill', async () => {
    const { svc, engines, externalIds } = make(index({ openDocs }));
    await svc.commit(
      'payments-received',
      csv([
        'Payment no,Date,Customer,Deposit to,Ref no,Invoice no,Amount,Memo',
        'P-1,2025-04-01,Lakeside Cafe,Checking,CHK 7,INV-1,70.00,Thanks',
      ]),
      {},
    );
    expect(
      engines.get(PaymentReceivesApplication).createPaymentReceived.mock
        .calls[0][0],
    ).toMatchObject({
      customerId: 50,
      depositAccountId: 1,
      amount: 70,
      paymentReceiveNo: 'P-1',
      referenceNo: 'CHK 7',
      statement: 'Thanks',
      entries: [{ index: 1, invoiceId: 900, paymentAmount: 70 }],
    });
    expect(externalIds.upsert.mock.calls[0][0]).toMatchObject({
      entityType: 'payment_received',
      externalId: 'P-1',
    });

    await svc.commit(
      'bill-payments',
      csv([
        'Check no,Date,Vendor,Payment account,Bill no,Amount',
        'C-1,2025-05-01,Paper Supply Co,Checking,B-1,60.00',
      ]),
      {},
    );
    const bp = engines.get(BillPaymentsApplication).createBillPayment.mock
      .calls[0][0];
    expect(bp).toMatchObject({
      vendorId: 60,
      paymentAccountId: 1,
      amount: 60,
      paymentNumber: 'C-1',
      entries: [{ billId: 800, paymentAmount: 60 }],
    });
    expect(bp.entries[0].index).toBeUndefined();
  });

  it('a payment over the open balance writes nothing', async () => {
    const { svc, externalIds } = make(index({ openDocs }));
    await expect(
      svc.commit(
        'payments-received',
        csv([
          'Payment no,Date,Customer,Deposit to,Invoice no,Amount',
          'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.01',
        ]),
        {},
      ),
    ).rejects.toMatchObject({ errorType: 'IMPORT_VALIDATION_FAILED' });
    expect(externalIds.upsert).not.toHaveBeenCalled();
  });

  it('opens vendor credits with purchasable item lines', async () => {
    const { svc, engines, externalIds } = make(index());
    await svc.commit(
      'vendor-credits',
      csv([
        'Vendor credit no,Vendor,Date,Product/Service,Qty,Rate',
        'VC-1,Paper Supply Co,2025-06-01,Paper,2,6.00',
      ]),
      {},
    );
    expect(
      engines.get(VendorCreditsApplicationService).createVendorCredit.mock
        .calls[0][0],
    ).toMatchObject({
      vendorId: 60,
      vendorCreditNumber: 'VC-1',
      open: true,
      entries: [{ itemId: 72, quantity: 2, rate: 6 }],
    });
    expect(externalIds.upsert.mock.calls[0][0].entityType).toBe(
      'vendor_credit',
    );
  });

  it('commits in time-boxed batches and resumes at next_batch_start', async () => {
    const file = csv([
      'Journal no,Date,Account,Debits,Credits',
      ...[1, 2, 3].flatMap((n) => [
        `JE-${n},2025-01-15,Office Supplies,1.00,`,
        `JE-${n},2025-01-15,Checking,,1.00`,
      ]),
    ]);
    const { svc, externalIds } = make(index());
    svc.commitBudgetMs = 0;
    const first = await svc.commit('journal-entries', file, {});
    expect(first).toMatchObject({
      created: 1,
      batchStart: 0,
      nextBatchStart: 1,
    });
    const second = await svc.commit('journal-entries', file, {
      batchStart: 1,
    });
    expect(second).toMatchObject({ created: 1, nextBatchStart: 2 });
    svc.commitBudgetMs = 60_000;
    const last = await svc.commit('journal-entries', file, { batchStart: 2 });
    expect(last).toMatchObject({ created: 1, nextBatchStart: null });
    expect(externalIds.upsert.mock.calls.map((c) => c[0].externalId)).toEqual([
      'JE-1',
      'JE-2',
      'JE-3',
    ]);
  });

  it('posts a journal without a number with tracking categories and the next auto journal number', async () => {
    const { svc, engines } = make(
      index({
        tracking: [
          {
            id: 1,
            name: 'Class',
            modules: ['manual_journals'],
            options: [{ id: 11, name: 'Retail', active: true }],
          },
        ],
      }),
    );
    const out = await svc.commit(
      'journal-entries',
      csv([
        'Date,Account,Debit,Credit,Class',
        '2025-01-15,Office Supplies,10.00,,Retail',
        '2025-01-15,Checking,,10.00,',
      ]),
      {},
    );
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const dto = engines.get(ManualJournalsApplication).createManualJournal.mock
      .calls[0][0];
    expect(dto.journalNumber).toBe('J-00007');
    expect(dto.entries[0].trackingCategories).toEqual([
      { categoryId: 1, optionId: 11 },
    ]);
  });

  const NUMBERLESS = csv([
    'Num,Date,Account,Debit,Credit',
    ',2025-01-15,Office Supplies,5.00,',
    ',2025-01-15,Checking,,5.00',
  ]);

  it('falls back to the stable IMP- number when the next auto number is taken or auto-numbering is off', async () => {
    const taken = make(index());
    // Only the engine's next number is taken (slice 3 also checks the IMP- fallback).
    taken.journalNumberTaken.mockImplementation(async (n) => n === 'J-00007');
    const out = await taken.svc.commit('journal-entries', NUMBERLESS, {});
    const key = out.rows[0].key;
    expect(out).toMatchObject({ created: 1, failed: 0 });
    expect(
      taken.engines.get(ManualJournalsApplication).createManualJournal.mock
        .calls[0][0].journalNumber,
    ).toBe(importJournalNumber(key));

    const off = make(index({ journalAutoNumber: false }));
    const dry = await off.svc.dryRun('journal-entries', NUMBERLESS, {});
    expect(dry.rows[0]).toMatchObject({
      action: 'create',
      errors: [],
      data: { number: importJournalNumber(key) },
    });
    await off.svc.commit('journal-entries', NUMBERLESS, {});
    expect(
      off.engines.get(AutoIncrementManualJournal).getNextJournalNumber,
    ).not.toHaveBeenCalled();
    expect(
      off.engines.get(ManualJournalsApplication).createManualJournal.mock
        .calls[0][0].journalNumber,
    ).toBe(importJournalNumber(key));
  });

  it('re-committing a journal without a number creates nothing and keeps its number', async () => {
    const first = make(index());
    const out = await first.svc.commit('journal-entries', NUMBERLESS, {});
    const key = out.rows[0].key;
    const again = make(
      index({ links: new Map([[key, 11]]) }),
      new Map([[key, 11]]),
    );
    const out2 = await again.svc.commit('journal-entries', NUMBERLESS, {});
    expect(out2).toMatchObject({
      created: 0,
      updated: 1,
      matched: 0,
      failed: 0,
    });
    const app = again.engines.get(ManualJournalsApplication);
    expect(app.createManualJournal).not.toHaveBeenCalled();
    const [id, dto] = app.editManualJournal.mock.calls[0];
    expect(id).toBe(11);
    expect(dto).not.toHaveProperty('journalNumber');
    expect(
      again.engines.get(AutoIncrementManualJournal).getNextJournalNumber,
    ).not.toHaveBeenCalled();
  });
});

describe('dueCentsOf', () => {
  it('mirrors the engine due amount in integer cents', () => {
    expect(
      dueCentsOf(
        {
          discountType: 'percentage',
          discount: 10,
          adjustment: 1.5,
          isInclusiveTax: false,
          taxAmountWithheld: 8.25,
          paymentAmount: 20,
          writtenoffAmount: 0,
          creditedAmount: 5,
        },
        100,
      ),
    ).toBe(10000 - 1000 + 150 + 825 - 2000 - 500);
    expect(
      dueCentsOf(
        {
          discountType: 'amount',
          discount: 3,
          isInclusiveTax: true,
          taxAmountWithheld: 9,
          paymentAmount: 0,
        },
        '50.10',
      ),
    ).toBe(4710);
    expect(dueCentsOf({ paymentAmount: 80 }, 50)).toBe(0);
  });
});
