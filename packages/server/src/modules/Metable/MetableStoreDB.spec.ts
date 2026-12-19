import { MetableDBStore } from './MetableStoreDB';

const makeStore = (repo: any) => {
  const store = new MetableDBStore({});
  store.extraColumns = ['group'];
  store.setRepository(repo);
  store.loaded = true;
  store.metadata = [
    { key: 'a', group: 'g', value: 1, _markAsUpdated: true },
    { key: 'b', group: 'g', value: 2, _markAsUpdated: true },
    { key: 'c', group: 'g', value: 3, _markAsDeleted: true },
    { key: 'd', group: 'g', value: 4, _markAsInserted: true },
  ] as any;
  return store;
};

describe('MetableDBStore.save', () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('runs writes one at a time: updated, deleted, inserted', async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const op = (name: string) => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      order.push(name);
      await tick();
      active--;
    };
    const repo = {
      update: op('update'),
      deleteBy: op('delete'),
      create: op('insert'),
    };
    const store = makeStore(repo);
    await store.save();
    expect(maxActive).toBe(1);
    expect(order).toEqual(['update', 'update', 'delete', 'insert']);
  });

  it('rejects on a failed write and skips the rest', async () => {
    const repo = {
      update: jest.fn().mockRejectedValue(new Error('boom')),
      deleteBy: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue(undefined),
    };
    const store = makeStore(repo);
    await expect(store.save()).rejects.toThrow('boom');
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.deleteBy).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
  });
});
