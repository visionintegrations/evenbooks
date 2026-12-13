import { describe, expect, it, vi } from 'vitest';
import { singleFlight } from './use-in-flight';

describe('singleFlight (form save guard)', () => {
  it('ignores a second call while the first is still running', async () => {
    let finish: () => void = () => undefined;
    const post = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const save = singleFlight({ current: false }, post);
    const first = save();
    await save(); // second Ctrl+S before the first resolves: returns at once
    expect(post).toHaveBeenCalledTimes(1);
    finish();
    await first;
    const third = save(); // allowed again once the first has finished
    expect(post).toHaveBeenCalledTimes(2);
    finish();
    await third;
  });

  it('releases the guard when the action throws', async () => {
    const post = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const save = singleFlight({ current: false }, post);
    await expect(save()).rejects.toThrow('boom');
    await save();
    expect(post).toHaveBeenCalledTimes(2);
  });
});
