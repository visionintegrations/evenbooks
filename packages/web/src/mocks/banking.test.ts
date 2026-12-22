import { beforeEach, describe, expect, it } from 'vitest';
import { bankingDs } from '@/data/banking/source';
import { mockBanking, resetMockBanking } from './banking';

describe('mockBanking', () => {
  beforeEach(() => resetMockBanking());

  it('is the banking source for a signed-out (sample data) session', () => {
    expect(bankingDs()).toBe(mockBanking);
  });

  it('moves a line from For review to Categorized and back with undo', async () => {
    const [first] = await mockBanking.transactions('ba1', 'review');
    expect(first).toBeDefined();
    await mockBanking.add(first!.id, {
      payeeId: null,
      memo: '',
      accountId: 'exp2',
      classId: null,
      locationId: null,
    });
    const categorized = await mockBanking.transactions('ba1', 'categorized');
    expect(categorized.map((l) => l.id)).toContain(first!.id);
    await expect(
      mockBanking.add(first!.id, {
        payeeId: null,
        memo: '',
        accountId: 'exp2',
        classId: null,
        locationId: null,
      }),
    ).rejects.toThrow(/no longer for review/);
    await mockBanking.undo(first!.id);
    const review = await mockBanking.transactions('ba1', 'review');
    expect(review.map((l) => l.id)).toContain(first!.id);
  });

  it('shows the category name and the chosen payee on a categorized line', async () => {
    const lines = await mockBanking.transactions('ba1', 'review');
    const spent = lines.find((l) => l.amount < 0)!;
    await mockBanking.add(spent.id, {
      payeeId: 'v02',
      memo: '',
      accountId: 'exp2',
      classId: null,
      locationId: null,
    });
    const done = (await mockBanking.transactions('ba1', 'categorized')).find((l) => l.id === spent.id)!;
    expect(done.payee).toBe('Bright Spark Electric');
    expect(done.result?.type === 'posting' && done.result.lines[0]?.accountName).toBe('Office supplies');
  });

  it('rejects a split that does not add up to the bank amount', async () => {
    const lines = await mockBanking.transactions('ba1', 'review');
    const spent = lines.find((l) => l.amount < 0)!;
    const abs = -spent.amount;
    const line = (amount: number) => ({
      accountId: 'exp2',
      amount,
      description: '',
      classId: null,
      locationId: null,
    });
    await expect(
      mockBanking.add(spent.id, {
        payeeId: null,
        memo: '',
        classId: null,
        locationId: null,
        lines: [line(abs - 1), line(0)],
      }),
    ).rejects.toThrow(/add up/);
    await mockBanking.add(spent.id, {
      payeeId: null,
      memo: '',
      classId: null,
      locationId: null,
      lines: [line(abs - 100), line(100)],
    });
    const [done] = (await mockBanking.transactions('ba1', 'categorized')).filter((l) => l.id === spent.id);
    expect(done?.result?.type === 'posting' && done.result.lines).toHaveLength(2);
  });

  it('previews and imports an OFX file, skipping duplicates on re-import', async () => {
    const ofx = `OFXHEADER:100\n<OFX><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261211<TRNAMT>-12.34<FITID>1<NAME>COFFEE SHOP</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261212<TRNAMT>500.00<FITID>2<NAME>CLIENT DEPOSIT</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1000.00</LEDGERBAL></OFX>`;
    const input = { accountId: 'ba2', content: ofx, fileName: 'stmt.qbo' };
    const p = await mockBanking.preview(input);
    expect(p).toMatchObject({
      format: 'ofx',
      total: 2,
      duplicates: 0,
      statementBalance: 100_000,
      needsMapping: false,
    });
    expect(p.rows[0]).toMatchObject({ date: '2026-12-11', amount: -1234 });
    expect(await mockBanking.importFile(input)).toMatchObject({ imported: 2, duplicates: 0 });
    expect(await mockBanking.importFile(input)).toMatchObject({ imported: 0, duplicates: 2 });
  });

  it('asks for a CSV mapping, then reads debit/credit columns', async () => {
    const csv = 'Date,Details,Debit,Credit\n12/01/2026,RENT,1500.00,\n12/02/2026,SALE,,250.50\n';
    const input = { accountId: 'ba2', content: csv, fileName: 'stmt.csv' };
    expect((await mockBanking.preview(input)).needsMapping).toBe(true);
    const mapped = await mockBanking.preview({
      ...input,
      csv: {
        dateColumn: 'Date',
        descriptionColumn: 'Details',
        amountMode: 'debit_credit',
        debitColumn: 'Debit',
        creditColumn: 'Credit',
        dateFormat: 'MM/DD/YYYY',
      },
    });
    expect(mapped.rows.map((r) => [r.date, r.amount])).toEqual([
      ['2026-12-01', -150_000],
      ['2026-12-02', 25_050],
    ]);
  });

  it('only finishes a reconciliation when the difference is zero', async () => {
    const { meta } = await mockBanking.reconciliations('ba1');
    const lines = await mockBanking.transactions('ba1', 'review');
    const l = lines[0]!;
    await mockBanking.add(l.id, {
      payeeId: null,
      memo: '',
      accountId: 'exp2',
      classId: null,
      locationId: null,
    });
    const ending = meta.beginningBalance + l.amount;
    const id = await mockBanking.startReconciliation({
      accountId: 'ba1',
      startDate: '2026-11-01',
      endDate: '2026-12-31',
      endingBalance: ending,
    });
    const detail = await mockBanking.reconciliation(id);
    const row = detail.rows.find((r) => r.referenceId === l.id)!;
    await expect(mockBanking.finishReconciliation(id, [], ending, [])).rejects.toThrow(/difference/);
    await mockBanking.finishReconciliation(id, [row], ending, []);
    const report = await mockBanking.report(id);
    expect(report).toMatchObject({ status: 'reconciled', difference: 0, clearedBalance: ending });
  });
});
