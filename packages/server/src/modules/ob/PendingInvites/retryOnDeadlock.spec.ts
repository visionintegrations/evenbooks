import { retryOnDeadlock } from './retryOnDeadlock';

describe('retryOnDeadlock', () => {
  const deadlock = { nativeError: { code: 'ER_LOCK_DEADLOCK' } };

  it('runs the work again after a deadlock', async () => {
    const work = jest
      .fn()
      .mockRejectedValueOnce(deadlock)
      .mockRejectedValueOnce({ code: 'ER_LOCK_DEADLOCK' })
      .mockResolvedValue('done');
    await expect(retryOnDeadlock(work)).resolves.toBe('done');
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('gives up after four times', async () => {
    const work = jest.fn().mockRejectedValue(deadlock);
    await expect(retryOnDeadlock(work)).rejects.toBe(deadlock);
    expect(work).toHaveBeenCalledTimes(4);
  });

  it('does not repeat any other error', async () => {
    const error = new Error('other');
    const work = jest.fn().mockRejectedValue(error);
    await expect(retryOnDeadlock(work)).rejects.toBe(error);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
