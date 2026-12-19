import 'reflect-metadata';
import { readdirSync } from 'fs';
import { basename, join } from 'path';
import { runAfterTransaction } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { createOfflineKnex, hooksSettled } from './testing';

const modulesDir = join(__dirname, '../..');
const files = (readdirSync(modulesDir, { recursive: true }) as string[])
  .filter((file) => /ValidateBulkDelete\w+\.service\.ts$/.test(file))
  .map((file) => [basename(file, '.service.ts'), join(modulesDir, file)]);

/**
 * These services find the deletable documents by deleting them in a transaction
 * that is rolled back, so nothing registered for after the commit may run.
 */
describe('checking documents for a bulk delete', () => {
  it('covers the services', () => {
    expect(files.length).toBeGreaterThanOrEqual(16);
  });

  it.each(files)('%s runs no after-commit hooks', async (_name, path) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Service = Object.values(require(path))[0] as any;
    const { db, statements } = createOfflineKnex();
    const hook = jest.fn();
    const deleteOne = jest.fn(async (id: number, trx: any) => {
      runAfterTransaction(trx, hook);
      if (id === 2) throw new Error('The document is in use.');
    });
    const deleteService = new Proxy({}, { get: () => deleteOne });
    const service = new Service(deleteService, () => db);
    const validate = Object.getOwnPropertyNames(Service.prototype).find(
      (name) => name.startsWith('validateBulkDelete'),
    );

    await expect(service[validate]([1, 2, 3])).resolves.toEqual({
      deletableCount: 2,
      nonDeletableCount: 1,
      deletableIds: [1, 3],
      nonDeletableIds: [2],
    });
    await hooksSettled();
    expect(deleteOne).toHaveBeenCalledTimes(3);
    expect(hook).not.toHaveBeenCalled();
    expect(statements[statements.length - 1]).toBe('ROLLBACK');
    await db.destroy();
  });

  it.each(files)('%s fails once the transaction is lost', async (_n, path) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Service = Object.values(require(path))[0] as any;
    const { db, statements } = createOfflineKnex();
    const deadlock = Object.assign(new Error('Deadlock found'), {
      code: 'ER_LOCK_DEADLOCK',
      errno: 1213,
    });
    const deleteOne = jest.fn(async (id: number) => {
      if (id === 2) throw deadlock;
    });
    const service = new Service(
      new Proxy({}, { get: () => deleteOne }),
      () => db,
    );
    const validate = Object.getOwnPropertyNames(Service.prototype).find(
      (name) => name.startsWith('validateBulkDelete'),
    );

    await expect(service[validate]([1, 2, 3])).rejects.toBe(deadlock);
    expect(deleteOne).toHaveBeenCalledTimes(2);
    expect(statements[statements.length - 1]).toBe('ROLLBACK');
    await db.destroy();
  });
});
