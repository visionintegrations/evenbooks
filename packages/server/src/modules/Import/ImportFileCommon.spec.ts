import { createOfflineKnex } from '../ob/TrialRun/testing';
import { ImportFileCommon } from './ImportFileCommon';

describe('ImportFileCommon rows of a lost transaction', () => {
  const { db } = createOfflineKnex();
  afterAll(() => db.destroy());

  const rows = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  const build = (error: Error) => {
    const importable = {
      transform: (row) => row,
      importable: jest.fn(async (row) => {
        if (row.name === 'b') throw error;
        return row;
      }),
    };
    const service = new ImportFileCommon(
      { validateData: async () => undefined } as any,
      { getResourceFields2: async () => ({}) } as any,
      { getImportable: async () => importable } as any,
    );
    return { service, importable };
  };
  const importFile = { resource: 'Item' } as any;

  it.each([
    ['a deadlock', { code: 'ER_LOCK_DEADLOCK', errno: 1213 }],
    ['a lost connection', { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }],
  ])('%s aborts the import', async (_name, props) => {
    const error = Object.assign(new Error('Lost.'), props);
    const { service, importable } = build(error);
    const trx = await db.transaction();

    await expect(service.import(importFile, rows, trx)).rejects.toBe(error);
    expect(importable.importable).toHaveBeenCalledTimes(2);
    await trx.rollback();
  });

  it('another error fails its own row only', async () => {
    const { service } = build(new Error('Failed.'));
    const trx = await db.transaction();
    const [success, failed] = await service.import(importFile, rows, trx);
    expect(success).toHaveLength(2);
    expect(failed).toHaveLength(1);
    await trx.commit();
  });
});
