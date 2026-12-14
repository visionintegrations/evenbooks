import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { KnexTimeoutError } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  isDuplicateKeyError,
  isEngineRefusal,
  KeyedLock,
} from './Payments.claim';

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

describe('Evenbooks M7a engine refusal vs transient failure', () => {
  it('treats engine business-rule errors as refusals', () => {
    expect(
      isEngineRefusal(new ServiceError('TRANSACTIONS_DATE_LOCKED', 'locked')),
    ).toBe(true);
    expect(isEngineRefusal(new BadRequestException('bad'))).toBe(true);
  });

  it('treats database, connection and timeout errors as transient', () => {
    for (const code of [
      'ER_LOCK_DEADLOCK',
      'ER_LOCK_WAIT_TIMEOUT',
      'ECONNRESET',
      'PROTOCOL_CONNECTION_LOST',
      '40001',
      '40P01',
    ]) {
      expect(isEngineRefusal({ code })).toBe(false);
      expect(
        isEngineRefusal(Object.assign(new ServiceError('X'), { code })),
      ).toBe(false);
    }
    expect(
      isEngineRefusal(Object.assign(new ServiceError('X'), { errno: 1213 })),
    ).toBe(false);
    expect(isEngineRefusal(new KnexTimeoutError('operation timed out'))).toBe(
      false,
    );
    expect(isEngineRefusal(new Error('connection lost'))).toBe(false);
    expect(isEngineRefusal(new InternalServerErrorException())).toBe(false);
    expect(isEngineRefusal(null)).toBe(false);
  });
});
