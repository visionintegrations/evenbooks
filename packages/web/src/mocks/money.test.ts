import { beforeEach, describe, expect, it } from 'vitest';
import { mockMoney, resetMoneyMock } from './money';

describe('sample-data money movement', () => {
  beforeEach(() => resetMoneyMock());

  it('a deposit takes its payments off the waiting list; void puts them back', async () => {
    const [first] = await mockMoney.undepositedItems();
    const d = await mockMoney.saveBankDeposit({
      depositAccountId: 'ba1',
      depositDate: '2026-12-14',
      referenceNo: '',
      memo: '',
      items: [{ type: first!.type, id: first!.id }],
      lines: [],
      cashBackAccountId: null,
      cashBackAmount: 0,
      cashBackMemo: '',
    });
    expect(d.total).toBe(first!.amount);
    expect((await mockMoney.undepositedItems()).map((i) => i.key)).not.toContain(first!.key);
    expect((await mockMoney.voidBankDeposit(d.id)).status).toBe('voided');
    expect((await mockMoney.undepositedItems()).map((i) => i.key)).toContain(first!.key);
  });

  it('a voided transfer keeps the document with a zero amount', async () => {
    const t = await mockMoney.saveTransfer({
      kind: 'transfer',
      date: '2026-12-14',
      fromAccountId: 'ba1',
      toAccountId: 'ba2',
      amount: 50_000,
      memo: '',
    });
    expect(await mockMoney.voidTransfer(t.id)).toMatchObject({ status: 'voided', amount: 0 });
    await expect(mockMoney.saveTransfer({ ...t, kind: 'transfer', toAccountId: 'ba1' })).rejects.toThrow();
  });
});
