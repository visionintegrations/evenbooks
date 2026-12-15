import { ManualJournalsApplication } from '@/modules/ManualJournals/ManualJournalsApplication.service';
import { ExpensesApplication } from '@/modules/Expenses/ExpensesApplication.service';
import { SaleReceiptApplication } from '@/modules/SaleReceipts/SaleReceiptApplication.service';
import { CreditNoteApplication } from '@/modules/CreditNotes/CreditNoteApplication.service';
import { SaleEstimatesApplication } from '@/modules/SaleEstimates/SaleEstimates.application';
import { QboTxnImportService } from './QboTxnImport.service';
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
  items: [{ id: 70, name: 'Consulting', sellable: true }],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  ...over,
});

function make(idx: TxnIndex, existing = new Map<string, number>()) {
  const engines = new Map<any, any>([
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
  return { svc, externalIds, engines };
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
