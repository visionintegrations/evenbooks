import { Knex } from 'knex';
import {
  rollbackTrialRun,
  runAfterTransaction,
  waitForTransaction,
} from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { createOfflineKnex, hooksSettled } from './testing';

describe('after-commit hooks', () => {
  let db: Knex;
  let statements: string[];
  let callback: jest.Mock;

  beforeEach(() => {
    ({ db, statements } = createOfflineKnex());
    callback = jest.fn();
  });

  afterEach(() => db.destroy());

  it('run at once without a transaction', async () => {
    await expect(waitForTransaction(undefined)).resolves.toBeUndefined();
    runAfterTransaction(undefined, callback);
    await hooksSettled();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('run once the transaction commits, not before', async () => {
    const trx = await db.transaction();
    runAfterTransaction(trx, callback);
    await hooksSettled();
    expect(callback).not.toHaveBeenCalled();

    await trx.commit();
    await hooksSettled();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('a trial run is rolled back and skips them', async () => {
    const trx = await db.transaction();
    runAfterTransaction(trx, callback);

    await expect(rollbackTrialRun(trx)).resolves.toBeUndefined();
    await hooksSettled();
    expect(callback).not.toHaveBeenCalled();
    expect(trx.isCompleted()).toBe(true);
    expect(statements).toEqual(['BEGIN;', 'ROLLBACK']);
  });

  describe('of a savepoint', () => {
    it('wait for every parent transaction', async () => {
      const trx = await db.transaction();
      const outer = await trx.transaction();
      const inner = await outer.transaction();
      runAfterTransaction(inner, callback);

      await inner.commit();
      await hooksSettled();
      expect(callback).not.toHaveBeenCalled();

      await outer.commit();
      await hooksSettled();
      expect(callback).not.toHaveBeenCalled();

      await trx.commit();
      await hooksSettled();
      expect(callback).toHaveBeenCalledTimes(1);
      expect(statements[statements.length - 1]).toBe('COMMIT;');
    });

    it('are skipped when the savepoint is rolled back and the parent commits', async () => {
      const trx = await db.transaction();
      const savepoint = await trx.transaction();
      runAfterTransaction(savepoint, callback);

      await savepoint.rollback(new Error('The row failed.'));
      await trx.commit();
      await hooksSettled();
      expect(callback).not.toHaveBeenCalled();
    });

    it('are skipped when the parent is rolled back after the release', async () => {
      const trx = await db.transaction();
      const savepoint = await trx.transaction();
      const waiting = waitForTransaction(savepoint);
      runAfterTransaction(savepoint, callback);

      await savepoint.commit();
      const error = new Error('The document failed.');
      const rejected = expect(waiting).rejects.toBe(error);
      await trx.rollback(error);
      await rejected;
      await hooksSettled();
      expect(callback).not.toHaveBeenCalled();
    });
  });
});
