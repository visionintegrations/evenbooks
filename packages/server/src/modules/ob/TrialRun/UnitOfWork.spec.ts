import { Knex } from 'knex';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import {
  commitTransaction,
  runAfterTransaction,
} from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { createOfflineKnex, hooksSettled } from './testing';

const connectionLost = () =>
  Object.assign(
    new Error('Connection lost: The server closed the connection.'),
    {
      code: 'PROTOCOL_CONNECTION_LOST',
      fatal: true,
    },
  );

describe('a commit that fails', () => {
  let db: Knex;
  let failures: Map<string, Error>;
  let statements: string[];
  let uow: UnitOfWork;
  let hook: jest.Mock;
  const unhandled = jest.fn();

  beforeEach(() => {
    ({ db, failures, statements } = createOfflineKnex());
    uow = new UnitOfWork(() => db);
    hook = jest.fn();
    unhandled.mockClear();
    process.on('unhandledRejection', unhandled);
  });

  afterEach(async () => {
    await hooksSettled();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    await db.destroy();
  });

  it('rejects the unit of work and skips the after-commit hooks', async () => {
    const error = connectionLost();
    failures.set('COMMIT;', error);

    await expect(
      uow.withTransaction(async (trx) => {
        runAfterTransaction(trx, hook);
        return 'saved';
      }),
    ).rejects.toBe(error);
    await hooksSettled();
    expect(hook).not.toHaveBeenCalled();
  });

  it('still resolves and runs the hooks when the commit succeeds', async () => {
    await expect(
      uow.withTransaction(async (trx) => {
        runAfterTransaction(trx, hook);
        return 'saved';
      }),
    ).resolves.toBe('saved');
    await hooksSettled();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('rejects the caller that owns the transaction', async () => {
    const error = connectionLost();
    failures.set('COMMIT;', error);
    const trx = await db.transaction();

    // The unit of work leaves the transaction of its caller open.
    await expect(
      uow.withTransaction(async (inner) => {
        runAfterTransaction(inner, hook);
        return 'saved';
      }, trx as any),
    ).resolves.toBe('saved');
    expect(statements).not.toContain('COMMIT;');

    await expect(commitTransaction(trx)).rejects.toBe(error);
    await hooksSettled();
    expect(hook).not.toHaveBeenCalled();
  });

  it('keeps the error of the work when the rollback fails too', async () => {
    failures.set('ROLLBACK', connectionLost());
    const error = new Error('The document failed.');
    await expect(
      uow.withTransaction(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});
