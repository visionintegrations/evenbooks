import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { UndoActionReversalSubscriber } from './UndoActionReversal.subscriber';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';

const trxFor = (bill: Record<string, any> | undefined) => {
  const first = jest.fn().mockResolvedValue(bill);
  const where = jest.fn(() => ({ first }));
  const trx: any = jest.fn(() => ({ where }));
  return trx;
};

const setup = () => {
  const reversal = {
    reverseOpenRows: jest
      .fn()
      .mockResolvedValue({ reversedEntries: 2, dates: ['2026-01-01'] }),
  };
  const lockingGuard = { transactionsLockingGuard: jest.fn() };
  const auditLog = { record: jest.fn() };
  const sub = new UndoActionReversalSubscriber(
    reversal as any,
    lockingGuard as any,
    auditLog as any,
  );
  return { sub, reversal, lockingGuard, auditLog };
};

describe('UndoActionReversalSubscriber (C1u PR 2)', () => {
  it('cancel write-off reverses the open InvoiceWriteOff rows under the sales lock', async () => {
    const { sub, reversal } = setup();
    const trx = trxFor(undefined);
    await sub.reverseWriteoffOnCancel({ saleInvoice: { id: 9 }, trx } as any);
    expect(reversal.reverseOpenRows).toHaveBeenCalledWith(
      'InvoiceWriteOff',
      9,
      trx,
      { lockGroup: TransactionsLockingGroup.Sales },
    );
  });

  it('landed cost removal checks the bill date lock, reverses LandedCost and audits', async () => {
    const { sub, reversal, lockingGuard, auditLog } = setup();
    const trx = trxFor({ billDate: '2026-01-01' });
    await sub.reverseLandedCostOnDelete({
      oldBillLandedCost: {
        id: 5,
        amount: 100,
        fromTransactionType: 'Bill',
        fromTransactionId: 3,
      },
      billId: 4,
      trx,
    } as any);
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-01-01',
      TransactionsLockingGroup.Purchases,
    );
    expect(reversal.reverseOpenRows).toHaveBeenCalledWith(
      'LandedCost',
      5,
      trx,
      { lockGroup: TransactionsLockingGroup.Purchases },
    );
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        trx,
        action: 'landed_cost_removed',
        subjectId: 4,
        metadata: expect.objectContaining({
          landedCostId: 5,
          reversedEntries: 2,
        }),
      }),
    );
  });

  it('a closed period refuses the landed cost removal before anything is reversed', async () => {
    const { sub, reversal, lockingGuard } = setup();
    lockingGuard.transactionsLockingGuard.mockRejectedValue(
      new Error('CLOSING_DATE'),
    );
    await expect(
      sub.reverseLandedCostOnDelete({
        oldBillLandedCost: { id: 5 },
        billId: 4,
        trx: trxFor({ billDate: '2020-01-01' }),
      } as any),
    ).rejects.toThrow('CLOSING_DATE');
    expect(reversal.reverseOpenRows).not.toHaveBeenCalled();
  });

  // Tripwire: an upstream sync must not bring the GL delete handlers back.
  it('the engine no longer deletes write-off or landed-cost ledger rows on undo', () => {
    const root = join(__dirname, '..', '..');
    const writeoff = readFileSync(
      join(root, 'SaleInvoices/subscribers/SaleInvoiceWriteoffSubscriber.ts'),
      'utf8',
    );
    const landed = readFileSync(
      join(
        root,
        'EE/BillLandedCosts/commands/LandedCostGLEntries.subscriber.ts',
      ),
      'utf8',
    );
    expect(writeoff).not.toContain('revertInvoiceWriteoffEntries');
    expect(writeoff).not.toContain('onWrittenoffCanceled');
    expect(landed).not.toContain('revertLandedCostGLEntries');
    expect(landed).not.toContain('billLandedCostEvents.onDeleted');
  });
});
