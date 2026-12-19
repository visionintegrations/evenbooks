import { knex, Knex } from 'knex';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { LostTransactionGuardClient } from './LostTransactionGuardClient';
import { isTransactionLostError } from './lostTransaction';

const deadlock = () =>
  Object.assign(new Error('ER_LOCK_DEADLOCK: Deadlock found'), {
    code: 'ER_LOCK_DEADLOCK',
    errno: 1213,
    fatal: false,
  });

describe('LostTransactionGuardClient', () => {
  let db: Knex;
  let sent: string[];
  let failures: Map<string, () => Error>;

  beforeEach(() => {
    sent = [];
    failures = new Map();

    // As the driver does: statements queue on the connection, and the ones behind
    // a failed statement are still sent.
    class OfflineClient extends LostTransactionGuardClient {
      _driver() {
        return {};
      }
      async acquireRawConnection() {
        let tail = Promise.resolve();
        return {
          state: 'connected',
          query: ({ sql }, _bindings, callback) => {
            tail = tail.then(async () => {
              await new Promise((resolve) => setTimeout(resolve, 2));
              sent.push(sql);
              const failure = failures.get(sql);
              if (failure) callback(failure());
              else callback(null, [], []);
            });
          },
        };
      }
      async destroyRawConnection() {}
    }
    db = knex({
      client: OfflineClient as any,
      connection: {},
      pool: { min: 0, max: 1 },
    });
  });

  afterEach(() => db.destroy());

  const settledIn = (trx: Knex, statements: string[]) =>
    Promise.allSettled(statements.map((sql) => trx.raw(sql)));

  it('sends nothing that was waiting behind a deadlock', async () => {
    failures.set('update a', deadlock);
    const uow = new UnitOfWork(() => db);
    let late: Promise<unknown>;

    await expect(
      uow.withTransaction(async (trx) => {
        late = settledIn(trx, ['insert b', 'insert c']);
        await Promise.all([
          trx.raw('update a'),
          trx.raw('insert d'),
          trx.raw('insert e'),
        ]);
      }),
    ).rejects.toMatchObject({ errno: 1213 });
    await late;
    expect(sent.slice(sent.indexOf('update a'))).toEqual([
      'update a',
      'ROLLBACK',
    ]);
  });

  it('refuses the commit after a deadlock that nobody reported', async () => {
    failures.set('update a', deadlock);
    const uow = new UnitOfWork(() => db);

    await expect(
      uow.withTransaction(async (trx) => {
        await trx.raw('update a').catch(() => {});
        await trx.raw('insert b').catch(() => {});
        return 'saved';
      }),
    ).rejects.toMatchObject({ errno: 1213, code: 'ER_LOCK_DEADLOCK' });
    expect(sent).not.toContain('insert b');
    expect(sent).not.toContain('COMMIT;');

    // The connection works again for the next transaction.
    await uow.withTransaction((trx) => trx.raw('insert f'));
    expect(sent.slice(-2)).toEqual(['insert f', 'COMMIT;']);
  });

  it('covers the savepoints of the transaction', async () => {
    failures.set('update a', deadlock);
    const trx = await db.transaction();
    await expect(
      trx.transaction((savepoint) => savepoint.raw('update a')),
    ).rejects.toMatchObject({ errno: 1213 });
    await expect(trx.raw('insert b')).rejects.toMatchObject({ errno: 1213 });
    await trx.rollback(new Error('Failed.'));
    expect(sent.slice(-2)).toEqual(['update a', 'ROLLBACK']);
  });

  it('goes on after an error that fails one statement only', async () => {
    failures.set('insert a', () =>
      Object.assign(new Error('Duplicate'), {
        code: 'ER_DUP_ENTRY',
        errno: 1062,
        fatal: false,
      }),
    );
    const trx = await db.transaction();
    await settledIn(trx, ['insert a', 'insert b']);
    await trx.commit();
    expect(sent.slice(-3)).toEqual(['insert a', 'insert b', 'COMMIT;']);
  });

  it('leaves statements outside of a transaction alone', async () => {
    failures.set('update a', deadlock);
    await settledIn(db, ['update a', 'insert b']);
    expect(sent).toEqual(['update a', 'insert b']);
  });
});

describe('isTransactionLostError', () => {
  it.each([
    ['a deadlock', { errno: 1213 }],
    ['a wrapped deadlock', { nativeError: { errno: 1213 } }],
    ['a lost connection', { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }],
    ['a reset connection', { code: 'ECONNRESET', fatal: true }],
    [
      'a connection that failed before',
      { code: 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', fatal: false },
    ],
  ])('is true for %s', (_name, error) => {
    expect(isTransactionLostError(error)).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['another error', new Error('Failed.')],
    ['a duplicate', { code: 'ER_DUP_ENTRY', errno: 1062, fatal: false }],
    ['a lock wait timeout', { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 }],
  ])('is false for %s', (_name, error) => {
    expect(isTransactionLostError(error)).toBe(false);
  });
});
