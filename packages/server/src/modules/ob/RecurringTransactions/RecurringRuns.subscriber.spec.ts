import 'reflect-metadata';
import { IsOptional } from 'class-validator';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { RecurringRunsSubscriber } from './RecurringRuns.subscriber';
import { EngineTxnCreator } from './EngineTxnCreator.service';
import { PendingRun, pendingRunStore } from './RecurringRun.context';
import { TXN_ENGINE } from './TxnEngineBindings';
import { OB_RECURRING_PREPARING } from './RecurringTransactions.types';

const pendingRun = (over: Partial<PendingRun> = {}): PendingRun => ({
  templateId: 1,
  txnType: 'bill',
  occurrenceKey: '2026-12-01',
  occurrenceDate: '2026-12-01',
  kind: 'scheduled',
  ...over,
});

function fakeRunModel() {
  const rows: any[] = [];
  const trxs: unknown[] = [];
  const model = () => ({
    query: (trx?: unknown) => ({
      insert: async (row: any) => {
        trxs.push(trx);
        if (
          rows.some(
            (r) =>
              r.templateId === row.templateId &&
              r.occurrenceKey === row.occurrenceKey,
          )
        ) {
          throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
        }
        rows.push(row);
        return row;
      },
    }),
  });
  return { model, rows, trxs };
}

describe('B4 RecurringRunsSubscriber', () => {
  it('listens to the created event of every recurring type', () => {
    const proto = RecurringRunsSubscriber.prototype as any;
    const listened = Object.getOwnPropertyNames(proto).flatMap((name) =>
      (Reflect.getMetadata(EVENT_LISTENER_METADATA, proto[name]) ?? []).map(
        (m: any) => m.event,
      ),
    );
    for (const binding of Object.values(TXN_ENGINE)) {
      expect(listened).toContain(binding.createdEvent);
    }
  });

  it('inserts the run row inside the engine transaction', async () => {
    const { model, rows, trxs } = fakeRunModel();
    const sub = new RecurringRunsSubscriber(model as any);
    const pending = pendingRun();
    await pendingRunStore.run(pending, () =>
      sub.onBill({ bill: { id: 42 }, trx: 'TRX' as any }),
    );
    expect(rows).toHaveLength(1);
    expect(trxs).toEqual(['TRX']);
    expect(pending.txnId).toBe(42);
  });

  it('throws (rolling the engine transaction back) when the created id cannot be read', async () => {
    const { model, rows } = fakeRunModel();
    const sub = new RecurringRunsSubscriber(model as any);
    await expect(
      pendingRunStore.run(pendingRun(), () =>
        sub.onBill({ trx: 'TRX' as any }),
      ),
    ).rejects.toThrow();
    expect(rows).toHaveLength(0);
  });
});

class FakeDto {
  @IsOptional()
  note?: string;
}

describe('B4 EngineTxnCreator', () => {
  const original = TXN_ENGINE.bill;
  afterEach(() => {
    TXN_ENGINE.bill = original;
  });

  function creatorWith(
    create: (pending: PendingRun) => Promise<{ id: number }>,
  ) {
    const { model, rows } = fakeRunModel();
    const sub = new RecurringRunsSubscriber(model as any);
    TXN_ENGINE.bill = {
      ...original,
      dto: FakeDto,
      create: () => create(pendingRunStore.getStore()!),
    };
    const emitted: any[] = [];
    const creator = new EngineTxnCreator(
      { resolve: async () => ({}) } as any,
      { get: () => 1 } as any,
      sub,
      {
        emitAsync: async (name: string, payload: any) => {
          emitted.push([name, payload]);
          return [];
        },
      } as any,
    );
    return { creator, rows, sub, emitted };
  }

  it('returns the id the run subscriber recorded', async () => {
    const { creator, rows, sub } = creatorWith(async () => {
      await sub.onBill({ bill: { id: 7 }, trx: 'TRX' as any });
      return { id: 7 };
    });
    const id = await creator.create(
      { id: 1, txnType: 'bill' } as any,
      {},
      pendingRun(),
    );
    expect(id).toBe(7);
    expect(rows).toHaveLength(1);
  });

  it('records the run itself when the created event never reached the subscriber', async () => {
    const { creator, rows } = creatorWith(async () => ({ id: 9 }));
    const id = await creator.create(
      { id: 1, txnType: 'bill' } as any,
      {},
      pendingRun(),
    );
    expect(id).toBe(9);
    expect(rows).toEqual([
      expect.objectContaining({
        templateId: 1,
        occurrenceKey: '2026-12-01',
        txnId: 9,
      }),
    ]);
  });

  it('fails loudly when that fallback finds the occurrence already recorded', async () => {
    const { creator, rows } = creatorWith(async () => ({ id: 9 }));
    rows.push({ templateId: 1, occurrenceKey: '2026-12-01', txnId: 5 });
    await expect(
      creator.create({ id: 1, txnType: 'bill' } as any, {}, pendingRun()),
    ).rejects.toMatchObject({ errorType: 'RECURRING_RUN_NOT_RECORDED' });
  });

  it('announces the validated payload before creating (the bill approval gate may hold it as a draft)', async () => {
    let seenAtCreate: unknown;
    const { creator, emitted, sub } = creatorWith(async () => {
      seenAtCreate = emitted.length;
      await sub.onBill({ bill: { id: 7 }, trx: 'TRX' as any });
      return { id: 7 };
    });
    await creator.create(
      { id: 1, txnType: 'bill', createdBy: 5 } as any,
      {},
      pendingRun(),
    );
    expect(emitted).toEqual([
      [
        OB_RECURRING_PREPARING,
        expect.objectContaining({
          txnType: 'bill',
          template: expect.objectContaining({ id: 1 }),
          dto: expect.any(FakeDto),
        }),
      ],
    ]);
    expect(seenAtCreate).toBe(1);
  });
});
