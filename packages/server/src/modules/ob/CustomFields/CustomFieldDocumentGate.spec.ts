import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { ServiceError } from '@/modules/Items/ServiceError';
import { VoidedDocumentEditGuardSubscriber } from '../Void/VoidedDocumentEditGuard.subscriber';
import { CustomFieldDocumentGate } from './CustomFieldDocumentGate';

/** A fake transaction: `trx(table)` answers rows by table name and records FOR UPDATE locks. */
const fakeTrx = (rows: Record<string, any>) => {
  const locks: string[] = [];
  const trx: any = (table: string) => {
    const q: any = {
      where: () => q,
      forUpdate: () => {
        locks.push(table);
        return q;
      },
      first: async () => rows[table],
    };
    return q;
  };
  return { trx, locks };
};

const errorType = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof ServiceError ? e.errorType : String(e);
  }
};

describe('M7.4a custom field values on documents: void and closing-date gate', () => {
  const closedConfig = {
    isEnabled: true,
    lockToDate: '2026-03-31',
    unlockFromDate: null,
    unlockToDate: null,
  };

  const make = (opts: { override?: 'allow' | 'reject' } = {}) => {
    const repo = {
      getTransactionsLocking: jest.fn().mockResolvedValue(closedConfig),
      getTransactionsLockingType: jest.fn().mockResolvedValue('all'),
    };
    const hook = {
      tryOverride: jest.fn(async () => {
        if (opts.override === 'allow') return true;
        throw new ServiceError('CLOSING_DATE_PASSWORD_REQUIRED');
      }),
    };
    const locking = new TransactionsLockingGuard(repo as any, hook as any);
    const voids = new VoidedDocumentEditGuardSubscriber((() => null) as any);
    return { gate: new CustomFieldDocumentGate(voids, locking), hook };
  };

  it('a voided invoice refuses the write (row locked first)', async () => {
    const { gate } = make({ override: 'allow' });
    const { trx, locks } = fakeTrx({
      salesInvoices: { id: 5, invoiceDate: '2026-05-01' },
      obDocumentVoids: { id: 1 },
    });
    expect(await errorType(gate.assertWritable('SaleInvoice', 5, trx))).toBe(
      'DOCUMENT_VOIDED',
    );
    expect(locks).toContain('salesInvoices');
  });

  it('a bill in a closed period is refused without the override', async () => {
    const { gate, hook } = make();
    const { trx } = fakeTrx({ bills: { id: 7, billDate: '2026-03-15' } });
    expect(await errorType(gate.assertWritable('Bill', 7, trx))).toBe(
      'CLOSING_DATE_PASSWORD_REQUIRED',
    );
    expect(hook.tryOverride).toHaveBeenCalled();
  });

  it('a bill in a closed period is accepted with the override', async () => {
    const { gate } = make({ override: 'allow' });
    const { trx } = fakeTrx({ bills: { id: 7, billDate: '2026-03-15' } });
    expect(await errorType(gate.assertWritable('Bill', 7, trx))).toBeNull();
  });

  it('a bill after the closing date needs no override', async () => {
    const { gate, hook } = make();
    const { trx } = fakeTrx({ bills: { id: 8, billDate: '2026-04-01' } });
    expect(await errorType(gate.assertWritable('Bill', 8, trx))).toBeNull();
    expect(hook.tryOverride).not.toHaveBeenCalled();
  });

  it('a missing document is reported as not found', async () => {
    const { gate } = make();
    const { trx } = fakeTrx({});
    expect(await errorType(gate.assertWritable('Expense', 9, trx))).toBe(
      'CUSTOM_FIELD_ENTITY_NOT_FOUND',
    );
  });

  it('contacts and items are unaffected by voids and the closing date', async () => {
    const { gate, hook } = make();
    const { trx, locks } = fakeTrx({ obDocumentVoids: { id: 1 } });
    for (const t of ['Customer', 'Vendor', 'Item'] as const) {
      expect(await errorType(gate.assertWritable(t, 3, trx))).toBeNull();
    }
    expect(locks).toEqual([]);
    expect(hook.tryOverride).not.toHaveBeenCalled();
  });
});
