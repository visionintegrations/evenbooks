import { isDuplicateKeyError, KeyedLock } from './Payments.claim';

describe('Evenbooks M7a event claim: duplicate-key detection', () => {
  it('recognises raw knex and Objection-wrapped MySQL duplicate errors', () => {
    expect(isDuplicateKeyError({ code: 'ER_DUP_ENTRY' })).toBe(true);
    expect(isDuplicateKeyError({ nativeError: { code: 'ER_DUP_ENTRY' } })).toBe(
      true,
    );
    expect(isDuplicateKeyError({ name: 'UniqueViolationError' })).toBe(true);
  });

  it('does not swallow other errors', () => {
    expect(isDuplicateKeyError({ code: 'ER_LOCK_DEADLOCK' })).toBe(false);
    expect(isDuplicateKeyError(new Error('boom'))).toBe(false);
    expect(isDuplicateKeyError(null)).toBe(false);
  });
});

describe('Evenbooks M7a keyed lock (one delivery per checkout at a time)', () => {
  it('runs tasks of one key one after another and other keys in parallel', async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const task = (name: string, ms: number) => async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
      return name;
    };
    const results = await Promise.all([
      lock.run('a', task('a1', 20)),
      lock.run('a', task('a2', 1)),
      lock.run('b', task('b1', 1)),
    ]);
    expect(results).toEqual(['a1', 'a2', 'b1']);
    expect(order.indexOf('a1:end')).toBeLessThan(order.indexOf('a2:start'));
    expect(order.indexOf('b1:start')).toBeLessThan(order.indexOf('a1:end'));
  });

  it('releases the key when a task fails', async () => {
    const lock = new KeyedLock();
    await expect(
      lock.run('a', async () => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');
    await expect(lock.run('a', async () => 'ok')).resolves.toBe('ok');
    expect(lock.size).toBe(0);
  });
});
